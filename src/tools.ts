// Bot が使う Computer Use の道具（deskduet の HTTP Agent API と MCP を包む）
import type { ToolDefinition, ToolDriver, ToolResult } from "@karakuri/plugin-sdk";
import { type Button, DeskduetClient, DeskduetError, type InputAction, NotConfiguredError, TakenOverError } from "./client.js";

/** 人が操作を奪っているときにモデルへ返す文 */
/** 管理者パスワードを入力する道具の名前 */
export const ADMIN_PASSWORD_TOOL = "desktop_type_admin_password";

/** 管理者パスワードを入れてはいけない窓（Web ページの欄に入れさせる誘導を断つ） */
const BROWSER_WINDOW = /chrom(e|ium)|firefox|navigator|epiphany|web ?browser|brave|vivaldi|opera/i;

export const TAKEN_OVER_MESSAGE =
  "人がデスクトップの操作を引き継いでいます（Take over）。いまは入力できません。desktop_screenshot で様子を確かめ、人が「AI に返す」を押すまで待つか、ユーザーにどうするか聞いてください。";

const XY = {
  x: { type: "number", description: "横の位置（スクリーンショット画像のピクセル）" },
  y: { type: "number", description: "縦の位置（スクリーンショット画像のピクセル）" },
};
const PAIR = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "[x, y]（画像のピクセル）" };
const BUTTON = { type: "string", enum: ["left", "middle", "right"], description: "既定 left" };
const NOTE = { type: "string", description: "なぜこの操作をするか（deskduet の記録に残る。短く）" };

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: "desktop_screenshot",
    label: "デスクトップの画面を見る",
    description:
      "隔離された Linux デスクトップのスクリーンショットを撮ります。ほかの道具の座標はすべて、最後に撮ったこの画像のピクセル（左上が 0,0）で指定します。操作の前に撮って位置を確かめ、操作の後は desktop_wait か撮り直しで結果を確かめます。",
    defaultAction: "allow",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "desktop_click",
    label: "デスクトップをクリック",
    description: "x, y をクリックします（省略すると今のポインタの位置）。count 2 でダブルクリック。",
    defaultAction: "allow",
    inputSchema: {
      type: "object",
      properties: { ...XY, button: BUTTON, count: { type: "integer", minimum: 1, maximum: 3, description: "既定 1" }, note: NOTE },
    },
  },
  {
    name: "desktop_move",
    label: "ポインタを動かす",
    description: "ポインタを x, y へ動かします（ホバーで出るメニューなどに）。",
    defaultAction: "allow",
    inputSchema: { type: "object", properties: { ...XY, note: NOTE }, required: ["x", "y"] },
  },
  {
    name: "desktop_drag",
    label: "ドラッグ",
    description: "from でボタンを押し、to まで動かして離します。",
    defaultAction: "allow",
    inputSchema: { type: "object", properties: { from: PAIR, to: PAIR, button: BUTTON, note: NOTE }, required: ["from", "to"] },
  },
  {
    name: "desktop_scroll",
    label: "スクロール",
    description: "x, y の上でホイールを回します（省略すると今の位置）。",
    defaultAction: "allow",
    inputSchema: {
      type: "object",
      properties: {
        ...XY,
        dy: { type: "integer", minimum: -50, maximum: 50, description: "下へ回す量（ホイールのクリック数。負で上）" },
        dx: { type: "integer", minimum: -50, maximum: 50, description: "右へ回す量（負で左）" },
        note: NOTE,
      },
    },
  },
  {
    name: "desktop_key",
    label: "キーを押す",
    description: "キーや組み合わせを押します。xdotool の名前（例: Return, Escape, Tab, ctrl+l, ctrl+shift+t, alt+F4, Page_Down）。",
    defaultAction: "allow",
    inputSchema: { type: "object", properties: { keys: { type: "string" }, note: NOTE }, required: ["keys"] },
  },
  {
    name: "desktop_type",
    label: "文字を入力",
    description: "フォーカスのある欄に文字を入力します（日本語も可）。改行を送るときは desktop_key の Return を使います。",
    defaultAction: "allow",
    inputSchema: { type: "object", properties: { text: { type: "string" }, note: NOTE }, required: ["text"] },
  },
  {
    name: ADMIN_PASSWORD_TOOL,
    label: "管理者パスワードを入力",
    description:
      "設定に保存した管理者パスワード（sudo など）を、フォーカスのある入力欄に打ち込みます。中身は返しません。sudo やパッケージの管理などで、OS が管理者パスワードを求める欄が出ているときだけ使います。Web ページの欄には使えません。使うたびにユーザーの確認が入ります。",
    defaultAction: "ask",
    inputSchema: {
      type: "object",
      properties: {
        submit: { type: "boolean", description: "入力の後に Return を押す（既定 true）" },
        purpose: { type: "string", description: "何のために求められているか（確認の画面に出る。例: apt install のための sudo）" },
      },
      required: ["purpose"],
    },
  },
  {
    name: "desktop_wait",
    label: "画面の変化を待つ",
    description:
      "撮り直しを繰り返さずに画面を待ちます。until change は最後のスクリーンショットから画面が変わるまで、until idle は idle_ms の間変わらなくなるまで（ページの読み込み後など）。アプリやページを開いた直後は until idle と change_first: true を使います。screenshot: true で終わったときの画面も返します。",
    defaultAction: "allow",
    inputSchema: {
      type: "object",
      properties: {
        until: { type: "string", enum: ["change", "idle"] },
        timeout_ms: { type: "integer", minimum: 1, maximum: 60000, description: "既定 10000" },
        idle_ms: { type: "integer", description: "until idle の静かな時間（既定 1000）" },
        change_first: { type: "boolean", description: "until idle で、まず変化を待ってから落ち着くのを待つ" },
        since: { type: "string", enum: ["screenshot", "now"], description: "何と比べるか（既定 screenshot）" },
        region: {
          type: "object",
          description: "見張る範囲（画像のピクセル）。入力欄の 1 文字など小さな変化を待つとき",
          properties: { x: { type: "number" }, y: { type: "number" }, width: { type: "number" }, height: { type: "number" } },
          required: ["x", "y", "width", "height"],
        },
        screenshot: { type: "boolean", description: "終わったときの画面も返す" },
      },
      required: ["until"],
    },
  },
  {
    name: "desktop_windows",
    label: "開いている窓の一覧",
    description: "開いている窓の題名・種類・位置（画像のピクセル）と、どれが前面かを返します。labwc では位置は null です。",
    defaultAction: "allow",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "desktop_exec",
    label: "デスクトップでコマンドを実行",
    description:
      "デスクトップのユーザーとして、ホームで sh -c を実行し、終了コード・標準出力・標準エラーを返します。画面に窓を出すプログラムは `prog >/dev/null 2>&1 &` で起動し、desktop_wait で表示を待ちます。",
    defaultAction: "auto",
    inputSchema: {
      type: "object",
      properties: {
        command: { type: "string" },
        timeout_ms: { type: "integer", minimum: 1, maximum: 300000, description: "既定 30000" },
        note: NOTE,
      },
      required: ["command"],
    },
  },
  {
    name: "desktop_read_file",
    label: "デスクトップのファイルを読む",
    description: "デスクトップのユーザーのホームにあるファイルを読みます（相対パスはホームから。8 MiB まで）。",
    defaultAction: "allow",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string" }, encoding: { type: "string", enum: ["text", "base64"], description: "既定 text" } },
      required: ["path"],
    },
  },
  {
    name: "desktop_write_file",
    label: "デスクトップにファイルを書く",
    description: "デスクトップのユーザーのホームにファイルを書きます（相対パスはホームから。フォルダは作られ、同名は上書き）。",
    defaultAction: "auto",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string" },
        content: { type: "string" },
        encoding: { type: "string", enum: ["text", "base64"], description: "既定 text" },
        note: NOTE,
      },
      required: ["path", "content"],
    },
  },
];

/** 最後にモデルへ見せた画像と、実際の画面の大きさ */
export interface View {
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
}

/** deskduet と同じ縮め方（縦横比を保ち、拡大はしない） */
export function fit(w: number, h: number, maxWidth: number): { width: number; height: number } {
  const s = Math.min(maxWidth / w, 1);
  if (s >= 1) return { width: w, height: h };
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

export class CoordinateError extends Error {}

/** 画像のピクセル → 画面のピクセル */
export function toScreen(view: View, x: unknown, y: unknown): [number, number] {
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) throw new CoordinateError("x と y は数で指定してください");
  if (x < 0 || y < 0 || x > view.width || y > view.height) {
    throw new CoordinateError(`(${x}, ${y}) は画面の外です。座標はスクリーンショット画像（${view.width}x${view.height}）のピクセルで指定してください`);
  }
  const sx = Math.round((x * view.screenWidth) / view.width);
  const sy = Math.round((y * view.screenHeight) / view.height);
  return [Math.min(view.screenWidth - 1, Math.max(0, sx)), Math.min(view.screenHeight - 1, Math.max(0, sy))];
}

/** 画面のピクセル → 画像のピクセル */
export function toImage(view: View, v: number, axis: "x" | "y"): number {
  return axis === "x" ? Math.round((v * view.width) / view.screenWidth) : Math.round((v * view.height) / view.screenHeight);
}

type Args = Record<string, unknown>;

const text = (t: string): ToolResult => ({ content: [{ type: "text", text: t }] });
const fail = (t: string): ToolResult => ({ content: [{ type: "text", text: t }], isError: true });
const b64 = (b: Uint8Array) => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("base64");

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
}
function button(v: unknown): Button | undefined {
  return v === "left" || v === "middle" || v === "right" ? v : undefined;
}
function intIn(v: unknown, min: number, max: number, label: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) throw new CoordinateError(`${label} は ${min}〜${max} の整数にしてください`);
  return v;
}
function pair(v: unknown, label: string): [unknown, unknown] {
  if (!Array.isArray(v) || v.length !== 2) throw new CoordinateError(`${label} は [x, y] で指定してください`);
  return [v[0], v[1]];
}

export interface DesktopToolsOptions {
  client: DeskduetClient;
  /** スクリーンショットを縮める幅（設定） */
  maxWidth(): Promise<number>;
  /** 保存した管理者パスワード（なければ undefined） */
  adminPassword?(): Promise<string | undefined>;
}

/** 道具の中身。ToolDriver から切り離してテストしやすくする */
export class DesktopTools {
  /** 最後にモデルへ見せた画像の大きさ。座標の換算に使う（プロセス全体で 1 つ） */
  view: View | undefined;

  constructor(private readonly o: DesktopToolsOptions) {}

  /** まだ画像を見せていなければ、今の画面の大きさと設定の幅から決める */
  private async currentView(signal?: AbortSignal): Promise<View> {
    if (this.view) return this.view;
    const s = await this.o.client.state({ signal });
    const f = fit(s.width, s.height, await this.o.maxWidth());
    return { ...f, screenWidth: s.width, screenHeight: s.height };
  }

  private async input(actions: InputAction[], note: unknown, signal?: AbortSignal) {
    await this.o.client.input(actions, str(note)?.slice(0, 200), signal);
  }

  async run(tool: string, a: Args, signal?: AbortSignal): Promise<ToolResult> {
    try {
      return await this.dispatch(tool, a, signal);
    } catch (e) {
      if (e instanceof TakenOverError) return fail(TAKEN_OVER_MESSAGE);
      if (e instanceof CoordinateError || e instanceof DeskduetError || e instanceof NotConfiguredError) return fail(e.message);
      throw e;
    }
  }

  private async dispatch(tool: string, a: Args, signal?: AbortSignal): Promise<ToolResult> {
    const c = this.o.client;
    switch (tool) {
      case "desktop_screenshot": {
        const [shot, control] = await Promise.all([c.screenshot(await this.o.maxWidth(), signal), c.control().catch(() => null)]);
        this.view = { width: shot.width, height: shot.height, screenWidth: shot.screenWidth, screenHeight: shot.screenHeight };
        let t = `画像 ${shot.width}x${shot.height}（座標はこの画像のピクセル）`;
        if (control === "person") t += "\nいまは人が操作しています。入力の道具は使えません。";
        return { content: [{ type: "text", text: t }, { type: "image", mimeType: "image/png", data: b64(shot.png) }] };
      }
      case "desktop_click": {
        const count = intIn(a.count, 1, 3, "count");
        const btn = button(a.button);
        const has = a.x !== undefined || a.y !== undefined;
        const view = has ? await this.currentView(signal) : undefined;
        const p = view ? toScreen(view, a.x, a.y) : undefined;
        await this.input([{ type: "click", ...(p ? { x: p[0], y: p[1] } : {}), ...(btn ? { button: btn } : {}), ...(count ? { count } : {}) }], a.note, signal);
        const what = count === 2 ? "ダブルクリック" : count === 3 ? "トリプルクリック" : "クリック";
        return text(`${has ? `(${a.x}, ${a.y}) を` : "今の位置で"}${btn && btn !== "left" ? `${btn} ボタンで` : ""}${what}しました`);
      }
      case "desktop_move": {
        const [x, y] = toScreen(await this.currentView(signal), a.x, a.y);
        await this.input([{ type: "move", x, y }], a.note, signal);
        return text(`ポインタを (${a.x}, ${a.y}) へ動かしました`);
      }
      case "desktop_drag": {
        const view = await this.currentView(signal);
        const [fx, fy] = pair(a.from, "from");
        const [tx, ty] = pair(a.to, "to");
        const from = toScreen(view, fx, fy);
        const to = toScreen(view, tx, ty);
        const btn = button(a.button);
        await this.input([{ type: "drag", from, to, ...(btn ? { button: btn } : {}) }], a.note, signal);
        return text(`(${fx}, ${fy}) から (${tx}, ${ty}) へドラッグしました`);
      }
      case "desktop_scroll": {
        const dx = intIn(a.dx, -50, 50, "dx") ?? 0;
        const dy = intIn(a.dy, -50, 50, "dy") ?? 0;
        if (!dx && !dy) throw new CoordinateError("dx か dy を指定してください");
        const has = a.x !== undefined || a.y !== undefined;
        const p = has ? toScreen(await this.currentView(signal), a.x, a.y) : undefined;
        await this.input([{ type: "scroll", ...(p ? { x: p[0], y: p[1] } : {}), dx, dy }], a.note, signal);
        return text(`スクロールしました（dx ${dx}, dy ${dy}）`);
      }
      case "desktop_key": {
        const keys = str(a.keys);
        if (!keys) throw new CoordinateError("keys を指定してください");
        await this.input([{ type: "key", keys }], a.note, signal);
        return text(`${keys} を押しました`);
      }
      case "desktop_type": {
        if (typeof a.text !== "string" || !a.text) throw new CoordinateError("text を指定してください");
        await this.input([{ type: "type", text: a.text }], a.note, signal);
        return text(`${[...a.text].length} 文字入力しました`);
      }
      case ADMIN_PASSWORD_TOOL:
        return this.typeAdminPassword(a, signal);
      case "desktop_wait":
        return this.wait(a, signal);
      case "desktop_windows": {
        const w = await c.windows(signal);
        const view = w.windows.some((x) => x.x !== null) ? await this.currentView(signal) : undefined;
        const conv = (v: number | null, axis: "x" | "y") => (v === null || !view ? v : toImage(view, v, axis));
        return text(
          JSON.stringify({
            active: w.active,
            windows: w.windows.map((x) => ({
              id: x.id,
              title: x.title,
              class: x.class,
              x: conv(x.x, "x"),
              y: conv(x.y, "y"),
              width: conv(x.width, "x"),
              height: conv(x.height, "y"),
            })),
          }),
        );
      }
      case "desktop_exec": {
        const command = typeof a.command === "string" ? a.command : "";
        if (!command.trim()) throw new CoordinateError("command を指定してください");
        const timeout = intIn(a.timeout_ms, 1, 300_000, "timeout_ms") ?? 30_000;
        const args: Args = { command, timeout_ms: timeout };
        if (str(a.note)) args.note = str(a.note);
        const r = await c.mcp("exec", args, { timeoutMs: timeout + 15_000, signal });
        return { content: [{ type: "text", text: r.text || "（出力なし）" }], ...(r.isError ? { isError: true } : {}) };
      }
      case "desktop_read_file": {
        const path = str(a.path);
        if (!path) throw new CoordinateError("path を指定してください");
        const r = await c.mcp("read_file", { path, ...(a.encoding === "base64" ? { encoding: "base64" } : {}) }, { signal });
        return { content: [{ type: "text", text: r.text }], ...(r.isError ? { isError: true } : {}) };
      }
      case "desktop_write_file": {
        const path = str(a.path);
        if (!path || typeof a.content !== "string") throw new CoordinateError("path と content を指定してください");
        const args: Args = { path, content: a.content };
        if (a.encoding === "base64") args.encoding = "base64";
        if (str(a.note)) args.note = str(a.note);
        const r = await c.mcp("write_file", args, { signal });
        return { content: [{ type: "text", text: r.text || "書きました" }], ...(r.isError ? { isError: true } : {}) };
      }
      default:
        return fail(`知らない道具です: ${tool}`);
    }
  }

  /** 中身はモデルにも結果にも出さず、deskduet の記録にも残さない（note を付けない） */
  private async typeAdminPassword(a: Args, signal?: AbortSignal): Promise<ToolResult> {
    const password = await this.o.adminPassword?.();
    if (!password) return fail("管理者パスワードが設定されていません。プラグインの設定で「管理者パスワード（sudo）」を入れてもらうよう、ユーザーに伝えてください");
    // 前に出ている窓がブラウザなら打たない。窓が分からないときは、ユーザーの確認を頼りにする
    const w = await this.o.client.windows(signal).catch(() => undefined);
    const active = w?.windows.find((x) => x.id === w.active);
    if (active && (BROWSER_WINDOW.test(active.class) || BROWSER_WINDOW.test(active.title))) {
      return fail(`前に出ている窓（${active.title || active.class}）はブラウザです。管理者パスワードは Web ページの欄には入力しません`);
    }
    const actions: InputAction[] = [{ type: "type", text: password }];
    if (a.submit !== false) actions.push({ type: "key", keys: "Return" });
    await this.o.client.input(actions, undefined, signal);
    return text(`管理者パスワードを入力しました${a.submit !== false ? "（Return も押しました）" : ""}。中身は表示しません。結果は画面で確かめてください`);
  }

  private async wait(a: Args, signal?: AbortSignal): Promise<ToolResult> {
    if (a.until !== "change" && a.until !== "idle") throw new CoordinateError('until は "change" か "idle" にしてください');
    const req: Args = { until: a.until };
    const timeout = intIn(a.timeout_ms, 1, 60_000, "timeout_ms");
    if (timeout) req.timeout_ms = timeout;
    if (a.until === "idle") {
      const idle = intIn(a.idle_ms, 1, 60_000, "idle_ms");
      if (idle) req.idle_ms = idle;
      if (a.change_first === true) req.change_first = true;
    }
    if (a.since === "now" || a.since === "screenshot") req.since = a.since;
    if (a.region && typeof a.region === "object") {
      const r = a.region as Args;
      const view = await this.currentView(signal);
      const [x, y] = toScreen(view, r.x, r.y);
      const [x2, y2] = toScreen(view, (r.x as number) + (r.width as number), (r.y as number) + (r.height as number));
      req.region = { x, y, width: Math.max(1, x2 - x), height: Math.max(1, y2 - y) };
    }
    const maxWidth = await this.o.maxWidth();
    if (a.screenshot === true) {
      req.screenshot = true;
      req.max_width = maxWidth;
    }
    const r = await this.o.client.wait(req, signal);
    const summary = r.timed_out ? "時間内に終わりませんでした（timed_out）" : r.changed ? "画面が変わりました" : "画面は変わっていません";
    if (r.image && r.width && r.height) {
      this.view = { width: r.width, height: r.height, screenWidth: r.screen_width, screenHeight: r.screen_height };
      return {
        content: [
          { type: "text", text: `${summary}（${r.elapsed_ms} ms）。画像 ${r.width}x${r.height}` },
          { type: "image", mimeType: "image/png", data: r.image },
        ],
      };
    }
    return text(`${summary}（${r.elapsed_ms} ms）`);
  }
}

export function createToolDriver(tools: DesktopTools): ToolDriver {
  return {
    kind: "deskduet",
    label: "デスクトップ操作（deskduet）",
    description: "別の PC の隔離された Linux デスクトップを、画面を見ながらマウス・キーボード・コマンドで操作します（接続先はプラグイン設定で入れます）",
    multiple: false,
    fields: [],
    parseConfig: () => ({}),
    // exec は最大 300 秒、wait は最大 60 秒
    timeoutMs: 330_000,
    async discover() {
      return TOOL_DEFINITIONS;
    },
    // 管理者パスワードの入力は、Bot の設定で「許可」にしても必ずユーザーが確かめる
    assess(tool) {
      return tool === ADMIN_PASSWORD_TOOL ? { atLeast: "ask", reasons: ["保存した管理者パスワードをデスクトップに入力します"] } : undefined;
    },
    async execute(_p, tool, rawArgs, ctx) {
      const a = (rawArgs && typeof rawArgs === "object" ? rawArgs : {}) as Args;
      return tools.run(tool, a, ctx?.signal);
    },
  };
}
