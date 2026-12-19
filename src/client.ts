// deskduet の HTTP Agent API を呼ぶ小さなクライアント（依存なし・Node の fetch）
import { parseSettings, type Settings } from "./config.js";

/** 人が操作を奪っているときの deskduet の答え（423 Locked / MCP の "Taken over by the user"） */
export class TakenOverError extends Error {
  constructor() {
    super("Taken over by the user");
  }
}

/** deskduet が失敗を返した・つながらない */
export class DeskduetError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** 時間内に応答がなかった */
    readonly timedOut = false,
  ) {
    super(message);
  }
}

/** 接続先が設定されていない */
export class NotConfiguredError extends Error {
  constructor() {
    super("deskduet の接続先が設定されていません。プラグイン設定で URL と WEB_PASSWORD を入れてください");
  }
}

export type Fetch = typeof fetch;

export interface Connection {
  settings: Settings;
  password: string;
}

export interface Shot {
  png: Uint8Array;
  /** 画像の大きさ */
  width: number;
  height: number;
  /** 実際の画面の大きさ */
  screenWidth: number;
  screenHeight: number;
}

export type Button = "left" | "middle" | "right";
export type InputAction =
  | { type: "move"; x: number; y: number }
  | { type: "click"; x?: number; y?: number; button?: Button; count?: number }
  | { type: "down" | "up"; button?: Button }
  | { type: "drag"; from: [number, number]; to: [number, number]; button?: Button }
  | { type: "scroll"; x?: number; y?: number; dx?: number; dy?: number }
  | { type: "key"; keys: string }
  | { type: "type"; text: string }
  | { type: "wait"; ms: number };

export interface WaitAnswer {
  timed_out: boolean;
  changed: boolean;
  elapsed_ms: number;
  screen_width: number;
  screen_height: number;
  /** screenshot: true のときだけ（base64 PNG） */
  image?: string;
  width?: number;
  height?: number;
}

export interface WindowInfo {
  id: number;
  title: string;
  class: string;
  x: number | null;
  y: number | null;
  width: number | null;
  height: number | null;
}

export interface DeskState {
  id: number;
  width: number;
  height: number;
  config?: { mode?: "person" | "agent"; record_mode?: string; webrtc_available?: boolean; fixed_resolution?: boolean };
  control: "agent" | "person" | null;
  recording: boolean;
  agent_action: { seq: number; text: string; x: number | null; y: number | null; click: boolean; ago_ms: number } | null;
}

export type Control = "agent" | "person";

export interface McpResult {
  text: string;
  isError: boolean;
  structured?: unknown;
}

/** PNG の IHDR から大きさを読む */
export function pngSize(b: Uint8Array): { width: number; height: number } | undefined {
  if (b.length < 24 || b[0] !== 0x89 || b[1] !== 0x50 || b[12] !== 0x49 || b[13] !== 0x48) return undefined;
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}

const TAKEN_OVER_TEXT = /taken over by the user/i;

export class DeskduetClient {
  constructor(
    /** 毎回最新の設定を読む（設定の変更がすぐ効くように） */
    private readonly connection: () => Promise<Connection | undefined>,
    private readonly fetchImpl: Fetch = (...a) => fetch(...a),
  ) {}

  async conn(): Promise<Connection> {
    const c = await this.connection();
    if (!c || !c.settings.url || !c.password) throw new NotConfiguredError();
    return c;
  }

  private async request(
    path: string,
    init: { method?: string; body?: unknown; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<Response> {
    const c = await this.conn();
    const timeoutMs = init.timeoutMs ?? c.settings.timeoutSec * 1000;
    const signals = [AbortSignal.timeout(timeoutMs)];
    if (init.signal) signals.push(init.signal);
    const headers: Record<string, string> = { Authorization: `Bearer ${c.password}` };
    if (init.body !== undefined) headers["Content-Type"] = "application/json";
    let res: Response;
    try {
      res = await this.fetchImpl(`${c.settings.url}${path}`, {
        method: init.method ?? (init.body !== undefined ? "POST" : "GET"),
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: AbortSignal.any(signals),
        redirect: "error",
      });
    } catch (e) {
      if (init.signal?.aborted) throw e;
      const name = e instanceof Error ? e.name : "";
      if (name === "TimeoutError" || name === "AbortError") throw new DeskduetError(`deskduet が ${Math.round(timeoutMs / 1000)} 秒以内に応答しませんでした`, undefined, true);
      const cause = e instanceof Error && e.cause instanceof Error ? `（${e.cause.message}）` : "";
      throw new DeskduetError(`deskduet に接続できません${cause}`);
    }
    if (res.ok) return res;
    if (res.status === 423) {
      await res.body?.cancel();
      throw new TakenOverError();
    }
    let detail = "";
    try {
      const text = await res.text();
      try {
        const j = JSON.parse(text) as { errorMessage?: unknown };
        detail = typeof j.errorMessage === "string" ? j.errorMessage : text;
      } catch {
        detail = text;
      }
    } catch {
      // 本文なし
    }
    detail = detail.trim().slice(0, 500);
    if (res.status === 401) throw new DeskduetError("deskduet に WEB_PASSWORD を断られました。プラグイン設定のパスワードを確かめてください", 401);
    if (res.status === 429) throw new DeskduetError("deskduet がパスワードの誤りが多すぎるとして一時的に断っています", 429);
    throw new DeskduetError(`deskduet がエラーを返しました（${res.status}${detail ? `: ${detail}` : ""}）`, res.status);
  }

  private async json<T>(path: string, init?: Parameters<DeskduetClient["request"]>[1]): Promise<T> {
    const res = await this.request(path, init);
    const body = (await res.json()) as { data?: T };
    return body.data as T;
  }

  async screenshot(maxWidth: number, signal?: AbortSignal): Promise<Shot> {
    const res = await this.request(`/api/screenshot?max_width=${maxWidth}`, { signal });
    const png = new Uint8Array(await res.arrayBuffer());
    const size = pngSize(png);
    if (!size) throw new DeskduetError("deskduet のスクリーンショットが PNG ではありません");
    const sw = Number(res.headers.get("x-screen-width"));
    const sh = Number(res.headers.get("x-screen-height"));
    return {
      png,
      width: size.width,
      height: size.height,
      screenWidth: sw > 0 ? sw : size.width,
      screenHeight: sh > 0 ? sh : size.height,
    };
  }

  async input(actions: InputAction[], note?: string, signal?: AbortSignal): Promise<void> {
    await this.request("/api/input", { body: note ? { actions, note } : { actions }, signal });
  }

  async wait(req: Record<string, unknown>, signal?: AbortSignal): Promise<WaitAnswer> {
    const t = typeof req.timeout_ms === "number" ? req.timeout_ms : 10_000;
    return this.json<WaitAnswer>("/api/wait", { body: req, timeoutMs: t + 15_000, signal });
  }

  async windows(signal?: AbortSignal): Promise<{ active: number | null; windows: WindowInfo[] }> {
    return this.json("/api/windows", { signal });
  }

  /** 今の状態。id を渡すと、それより新しい変化があるまで deskduet が最大 30 秒待つ */
  async state(opts: { id?: number; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<DeskState> {
    const q = opts.id !== undefined ? `?id=${opts.id}` : "";
    return this.json<DeskState>(`/api/state${q}`, { timeoutMs: opts.timeoutMs, signal: opts.signal });
  }

  /** MODE=person では操作権がない（deskduet は 404）ので null */
  async control(): Promise<Control | null> {
    try {
      const d = await this.json<{ by: Control }>("/api/control");
      return d.by;
    } catch (e) {
      if (e instanceof DeskduetError && e.status === 404) return null;
      throw e;
    }
  }

  async setControl(by: Control): Promise<Control> {
    const d = await this.json<{ by: Control }>("/api/control", { method: "PUT", body: { by } });
    return d.by;
  }

  /** MCP の道具を 1 回呼ぶ（exec・ファイル・クリップボードなど HTTP にないもの） */
  async mcp(name: string, args: Record<string, unknown>, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<McpResult> {
    const res = await this.request("/api/mcp", {
      body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    const body = (await res.json()) as {
      result?: { content?: { type: string; text?: string }[]; isError?: boolean; structuredContent?: unknown };
      error?: { message?: string };
    };
    if (body.error) throw new DeskduetError(`deskduet の MCP がエラーを返しました: ${body.error.message ?? "不明"}`);
    const r = body.result ?? {};
    const text = (r.content ?? [])
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text)
      .join("\n");
    if (r.isError && TAKEN_OVER_TEXT.test(text)) throw new TakenOverError();
    return { text, isError: r.isError === true, structured: r.structuredContent };
  }
}

/** プラグインの設定から接続情報を作る */
export function connectionFrom(values: Record<string, unknown>, password: string | undefined): Connection | undefined {
  let settings: Settings;
  try {
    settings = parseSettings(values);
  } catch {
    return undefined;
  }
  if (!settings.url || !password) return undefined;
  return { settings, password };
}
