import { describe, expect, it } from "vitest";
import { DeskduetClient, type Fetch, pngSize } from "../src/client.js";
import { parseSettings, websockifyUrl } from "../src/config.js";
import { stateView } from "../src/routes.js";
import { ADMIN_PASSWORD_TOOL, createToolDriver, DesktopTools, fit, TAKEN_OVER_MESSAGE, toScreen } from "../src/tools.js";
import { createWsResolver } from "../src/ws.js";
// @ts-expect-error 画面側の素の JS
import { createBridge, PROTOCOL } from "../ui-src/bridge.js";

/** 幅 w・高さ h の PNG の先頭だけ（IHDR まで） */
function fakePng(w: number, h: number): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const v = new DataView(b.buffer);
  v.setUint32(16, w);
  v.setUint32(20, h);
  return b;
}

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** deskduet のふり。画面は 1920x1080、操作権は control */
function fakeDeskduet(opts: { control?: "agent" | "person"; screen?: [number, number]; active?: { title: string; class: string } } = {}) {
  const calls: Call[] = [];
  let control = opts.control ?? "agent";
  const [sw, sh] = opts.screen ?? [1920, 1080];
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(status === 200 ? { code: 200, data } : data), { status, headers: { "content-type": "application/json" } });
  const f: Fetch = async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, headers: init?.headers as Record<string, string>, body });
    const u = new URL(url);
    if ((init?.headers as Record<string, string>).Authorization !== "Bearer pw") return new Response("", { status: 401 });
    switch (`${method} ${u.pathname}`) {
      case "GET /api/screenshot": {
        const max = Number(u.searchParams.get("max_width"));
        const s = fit(sw, sh, max);
        return new Response(fakePng(s.width, s.height), { headers: { "content-type": "image/png", "x-screen-width": String(sw), "x-screen-height": String(sh) } });
      }
      case "POST /api/input":
        if (control === "person") return json({ code: 423, errorMessage: "Taken over by the user" }, 423);
        return json(undefined);
      case "GET /api/state":
        return json({ id: 7, width: sw, height: sh, config: { mode: "agent" }, control, recording: false, agent_action: null });
      case "GET /api/control":
        return json({ by: control });
      case "PUT /api/control":
        control = (body as { by: "agent" | "person" }).by;
        return json({ by: control });
      case "GET /api/windows":
        return json({ active: 1, windows: [{ id: 1, title: opts.active?.title ?? "端末", class: opts.active?.class ?? "foot", x: 960, y: 540, width: 480, height: 270 }] });
      case "POST /api/wait":
        return json({ timed_out: false, changed: true, elapsed_ms: 120, screen_width: sw, screen_height: sh });
      case "POST /api/mcp": {
        const p = (body as { params: { name: string } }).params;
        if (control === "person" && p.name === "exec")
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Taken over by the user. Take a screenshot..." }], isError: true } }));
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "exit code 0\n--- stdout ---\nhi" }] } }), {
          headers: { "content-type": "application/json" },
        });
      }
    }
    return new Response("", { status: 404 });
  };
  return { calls, fetch: f, setControl: (c: "agent" | "person") => (control = c) };
}

function setup(opts: Parameters<typeof fakeDeskduet>[0] & { maxWidth?: number; adminPassword?: string } = {}) {
  const d = fakeDeskduet(opts);
  const client = new DeskduetClient(async () => ({ settings: { url: "http://desk.lan:6080", maxWidth: opts.maxWidth ?? 1280, timeoutSec: 30 }, password: "pw" }), d.fetch);
  const tools = new DesktopTools({ client, maxWidth: async () => opts.maxWidth ?? 1280, adminPassword: async () => opts.adminPassword });
  return { ...d, client, tools };
}

const lastInput = (calls: Call[]) => calls.filter((c) => c.url.endsWith("/api/input")).at(-1)?.body as { actions: unknown[]; note?: string };
const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.map((c) => c.text ?? "").join("\n");

describe("設定", () => {
  it("URL を正規化し、既定値を入れる", () => {
    expect(parseSettings({ url: " http://192.168.1.20:6080/ " })).toEqual({ url: "http://192.168.1.20:6080", maxWidth: 1280, timeoutSec: 30 });
    expect(parseSettings({ url: "https://desk.example.com/desk/", maxWidth: "1024", timeoutSec: 60 })).toEqual({
      url: "https://desk.example.com/desk",
      maxWidth: 1024,
      timeoutSec: 60,
    });
    expect(parseSettings({}).url).toBe("");
  });

  it("おかしな値を断る", () => {
    expect(() => parseSettings({ url: "ftp://x" })).toThrow(/http/);
    expect(() => parseSettings({ url: "http://u:p@x" })).toThrow(/パスワード/);
    expect(() => parseSettings({ url: "http://x/?a=1" })).toThrow();
    expect(() => parseSettings({ url: "http://x", maxWidth: 10 })).toThrow(/320/);
    expect(() => parseSettings({ url: "http://x", maxWidth: 1000.5 })).toThrow();
  });

  it("websockify の URL", () => {
    expect(websockifyUrl("http://192.168.1.20:6080")).toBe("ws://192.168.1.20:6080/websockify");
    expect(websockifyUrl("https://desk.example.com/desk")).toBe("wss://desk.example.com/desk/websockify");
  });
});

describe("座標", () => {
  it("deskduet と同じ縮め方", () => {
    expect(fit(1920, 1080, 1280)).toEqual({ width: 1280, height: 720 });
    expect(fit(1280, 720, 1920)).toEqual({ width: 1280, height: 720 });
    expect(fit(1366, 768, 1280)).toEqual({ width: 1280, height: 720 });
  });

  it("画像のピクセルを画面のピクセルに直す", () => {
    const v = { width: 1280, height: 720, screenWidth: 1920, screenHeight: 1080 };
    expect(toScreen(v, 640, 360)).toEqual([960, 540]);
    expect(toScreen(v, 0, 0)).toEqual([0, 0]);
    expect(toScreen(v, 1280, 720)).toEqual([1919, 1079]);
    expect(() => toScreen(v, 1300, 10)).toThrow(/画面の外/);
    expect(() => toScreen(v, "1", 10)).toThrow();
  });

  it("PNG の大きさを読む", () => {
    expect(pngSize(fakePng(800, 600))).toEqual({ width: 800, height: 600 });
    expect(pngSize(new Uint8Array(10))).toBeUndefined();
  });
});

describe("道具", () => {
  it("スクリーンショットは画像で返し、その大きさで座標を換算する", async () => {
    const t = setup();
    const r = await t.tools.run("desktop_screenshot", {});
    expect(r.isError).toBeUndefined();
    expect(r.content[1]).toMatchObject({ type: "image", mimeType: "image/png" });
    expect(textOf(r)).toContain("1280x720");
    expect(t.calls[0]!.url).toBe("http://desk.lan:6080/api/screenshot?max_width=1280");
    expect(t.calls[0]!.headers.Authorization).toBe("Bearer pw");

    await t.tools.run("desktop_click", { x: 100, y: 200, count: 2, note: "開く" });
    expect(lastInput(t.calls)).toEqual({ actions: [{ type: "click", x: 150, y: 300, count: 2 }], note: "開く" });

    await t.tools.run("desktop_drag", { from: [0, 0], to: [640, 360], button: "right" });
    expect(lastInput(t.calls).actions).toEqual([{ type: "drag", from: [0, 0], to: [960, 540], button: "right" }]);

    await t.tools.run("desktop_scroll", { x: 10, y: 10, dy: 3 });
    expect(lastInput(t.calls).actions).toEqual([{ type: "scroll", x: 15, y: 15, dx: 0, dy: 3 }]);

    await t.tools.run("desktop_key", { keys: "ctrl+l" });
    await t.tools.run("desktop_type", { text: "こんにちは" });
    expect(lastInput(t.calls).actions).toEqual([{ type: "type", text: "こんにちは" }]);
  });

  it("まだ画面を見ていなければ、今の画面の大きさと設定の幅で換算する", async () => {
    const t = setup({ maxWidth: 960 });
    await t.tools.run("desktop_move", { x: 480, y: 270 });
    expect(t.calls.some((c) => c.url.includes("/api/state"))).toBe(true);
    expect(lastInput(t.calls).actions).toEqual([{ type: "move", x: 960, y: 540 }]);
  });

  it("座標なしのクリックは今の位置", async () => {
    const t = setup();
    await t.tools.run("desktop_click", {});
    expect(lastInput(t.calls).actions).toEqual([{ type: "click" }]);
  });

  it("画面の外はエラーで返し、deskduet に送らない", async () => {
    const t = setup();
    await t.tools.run("desktop_screenshot", {});
    const r = await t.tools.run("desktop_click", { x: 5000, y: 10 });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("1280x720");
    expect(t.calls.some((c) => c.url.endsWith("/api/input"))).toBe(false);
  });

  it("人が操作を奪っているときは 423 を分かる文で返す", async () => {
    const t = setup({ control: "person" });
    const r = await t.tools.run("desktop_click", { x: 1, y: 1 });
    expect(r).toEqual({ content: [{ type: "text", text: TAKEN_OVER_MESSAGE }], isError: true });
    const shot = await t.tools.run("desktop_screenshot", {});
    expect(shot.isError).toBeUndefined();
    expect(textOf(shot)).toContain("人が操作しています");
    const ex = await t.tools.run("desktop_exec", { command: "echo hi" });
    expect(textOf(ex)).toBe(TAKEN_OVER_MESSAGE);
  });

  it("exec は MCP の tools/call で呼ぶ", async () => {
    const t = setup();
    const r = await t.tools.run("desktop_exec", { command: "echo hi", timeout_ms: 5000 });
    expect(textOf(r)).toContain("hi");
    const call = t.calls.at(-1)!;
    expect(call.url).toBe("http://desk.lan:6080/api/mcp");
    expect(call.body).toMatchObject({ method: "tools/call", params: { name: "exec", arguments: { command: "echo hi", timeout_ms: 5000 } } });
  });

  it("wait の範囲を換算し、窓の位置は画像のピクセルで返す", async () => {
    const t = setup();
    await t.tools.run("desktop_screenshot", {});
    const r = await t.tools.run("desktop_wait", { until: "idle", change_first: true, region: { x: 100, y: 100, width: 200, height: 100 } });
    expect(textOf(r)).toContain("画面が変わりました");
    expect(t.calls.at(-1)!.body).toEqual({ until: "idle", change_first: true, region: { x: 150, y: 150, width: 300, height: 150 } });
    const w = JSON.parse(textOf(await t.tools.run("desktop_windows", {})));
    expect(w.windows[0]).toMatchObject({ x: 640, y: 360, width: 320, height: 180 });
  });

  it("つながらない・パスワード違い・未設定はエラーの結果にする", async () => {
    const bad = new DeskduetClient(async () => ({ settings: { url: "http://desk.lan:6080", maxWidth: 1280, timeoutSec: 30 }, password: "nope" }), fakeDeskduet().fetch);
    const r1 = await new DesktopTools({ client: bad, maxWidth: async () => 1280 }).run("desktop_screenshot", {});
    expect(r1.isError).toBe(true);
    expect(textOf(r1)).toContain("WEB_PASSWORD");

    const down = new DeskduetClient(
      async () => ({ settings: { url: "http://desk.lan:6080", maxWidth: 1280, timeoutSec: 30 }, password: "pw" }),
      async () => {
        throw new TypeError("fetch failed", { cause: new Error("connect ECONNREFUSED") });
      },
    );
    const r2 = await new DesktopTools({ client: down, maxWidth: async () => 1280 }).run("desktop_screenshot", {});
    expect(textOf(r2)).toContain("ECONNREFUSED");

    const none = new DeskduetClient(async () => undefined);
    const r3 = await new DesktopTools({ client: none, maxWidth: async () => 1280 }).run("desktop_key", { keys: "Return" });
    expect(textOf(r3)).toContain("設定されていません");
  });

  it("管理者パスワードは中身を見せずに入力し、記録用の note も付けない", async () => {
    const t = setup({ adminPassword: "s3cr3t-pw" });
    const r = await t.tools.run(ADMIN_PASSWORD_TOOL, { purpose: "apt install のための sudo" });
    expect(r.isError).toBeUndefined();
    expect(JSON.stringify(r)).not.toContain("s3cr3t-pw");
    expect(lastInput(t.calls)).toEqual({ actions: [{ type: "type", text: "s3cr3t-pw" }, { type: "key", keys: "Return" }] });

    await t.tools.run(ADMIN_PASSWORD_TOOL, { purpose: "x", submit: false });
    expect(lastInput(t.calls)).toEqual({ actions: [{ type: "type", text: "s3cr3t-pw" }] });
  });

  it("管理者パスワードは、未設定・ブラウザが前・人が操作中なら入力しない", async () => {
    const none = setup();
    expect(textOf(await none.tools.run(ADMIN_PASSWORD_TOOL, { purpose: "x" }))).toContain("設定されていません");
    expect(lastInput(none.calls)).toBeUndefined();

    const browser = setup({ adminPassword: "s3cr3t-pw", active: { title: "Sign in - Chromium", class: "chromium" } });
    const r = await browser.tools.run(ADMIN_PASSWORD_TOOL, { purpose: "x" });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toContain("ブラウザ");
    expect(lastInput(browser.calls)).toBeUndefined();

    const taken = setup({ adminPassword: "s3cr3t-pw", control: "person" });
    expect(textOf(await taken.tools.run(ADMIN_PASSWORD_TOOL, { purpose: "x" }))).toBe(TAKEN_OVER_MESSAGE);
  });

  it("管理者パスワードの道具は、Bot の設定に関わらず必ずユーザーが確かめる", () => {
    const d = createToolDriver(setup().tools);
    expect(d.assess?.(ADMIN_PASSWORD_TOOL, {}, {})).toMatchObject({ atLeast: "ask" });
    expect(d.assess?.("desktop_type", {}, {})).toBeUndefined();
  });

  it("ToolDriver は道具の一覧を返す", async () => {
    const t = setup();
    const d = createToolDriver(t.tools);
    expect(d.kind).toBe("deskduet");
    const defs = await d.discover({} as never, new AbortController().signal);
    expect(defs.map((x) => x.name)).toContain("desktop_screenshot");
    expect(defs.every((x) => x.name.startsWith("desktop_"))).toBe(true);
  });
});

describe("操作権と状態", () => {
  it("状態は画面に要る分だけにする", () => {
    expect(
      stateView({
        id: 3,
        width: 1920,
        height: 1080,
        config: { mode: "agent", record_mode: "agent" },
        control: "person",
        recording: true,
        agent_action: { seq: 1, text: "Clicked", x: 1, y: 2, click: true, ago_ms: 500 },
      }),
    ).toEqual({ id: 3, width: 1920, height: 1080, mode: "agent", control: "person", recording: true, agentAction: { text: "Clicked", agoMs: 500 } });
  });

  it("操作権を奪う・返す", async () => {
    const t = setup();
    expect(await t.client.control()).toBe("agent");
    expect(await t.client.setControl("person")).toBe("person");
    expect(t.calls.at(-1)).toMatchObject({ method: "PUT", body: { by: "person" } });
    expect(await t.client.control()).toBe("person");
  });
});

describe("WebSocket 中継", () => {
  const helpers = { conflict: (m: string) => Object.assign(new Error(m), { code: "conflict" }) } as never;
  const user = { sub: "me" };

  it("/vnc を deskduet の /websockify へ、パスワードを付けてつなぐ", async () => {
    const t = setup();
    const resolve = createWsResolver(t.client, helpers);
    expect(await resolve({ path: "/vnc", search: "", protocols: ["binary"], user })).toEqual({
      url: "ws://desk.lan:6080/websockify",
      headers: { Authorization: "Bearer pw" },
    });
    expect(await resolve({ path: "/other", search: "", protocols: [], user })).toBeUndefined();
  });

  it("未設定なら断る", async () => {
    const resolve = createWsResolver(new DeskduetClient(async () => undefined), helpers);
    await expect(resolve({ path: "/vnc", search: "", protocols: [], user })).rejects.toThrow(/設定されていません/);
  });
});

describe("画面側のブリッジ（WebSocket の代わり）", () => {
  function fakeWindow() {
    const listeners: ((e: { source: unknown; data: unknown }) => void)[] = [];
    const sent: { id: string; method: string; params: Record<string, unknown> }[] = [];
    const parent = { postMessage: (m: never) => sent.push(m) };
    const win = { parent, addEventListener: (_t: string, f: (typeof listeners)[number]) => listeners.push(f) };
    const deliver = (data: unknown) => listeners.forEach((f) => f({ source: parent, data }));
    return { win, sent, deliver };
  }

  it("noVNC が求める形で、開く・受ける・送る・閉じる", async () => {
    const w = fakeWindow();
    const bridge = createBridge(w.win);
    const sock = bridge.ws.connect("/vnc", ["binary"]);
    // noVNC の Websock.attach が確かめる名前
    const names = [...Object.keys(sock), ...Object.getOwnPropertyNames(Object.getPrototypeOf(sock))];
    for (const p of ["send", "close", "binaryType", "onerror", "onmessage", "onopen", "protocol", "readyState"]) expect(names).toContain(p);

    const open = w.sent[0]!;
    expect(open).toMatchObject({ protocol: PROTOCOL, method: "ws.open", params: { path: "/vnc", protocols: ["binary"] } });
    const socketId = open.params.socketId as string;
    expect(socketId).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
    expect(sock.readyState).toBe(0);
    w.deliver({ protocol: PROTOCOL, id: open.id, ok: true });

    const got: string[] = [];
    sock.onopen = () => got.push("open");
    sock.onmessage = (e: { data: ArrayBuffer }) => got.push(`msg:${e.data.byteLength}`);
    sock.onclose = (e: { code: number }) => got.push(`close:${e.code}`);
    w.deliver({ protocol: PROTOCOL, event: "ws.open", socketId, protocolName: "binary" });
    expect(sock.readyState).toBe(1);
    expect(sock.protocol).toBe("binary");
    w.deliver({ protocol: PROTOCOL, event: "ws.message", socketId, data: new ArrayBuffer(12) });

    // Uint8Array の一部は、その範囲だけの ArrayBuffer にして送る
    const buf = new Uint8Array([1, 2, 3, 4, 5]);
    sock.send(buf.subarray(1, 3));
    const send = w.sent.at(-1)!;
    expect(send.method).toBe("ws.send");
    expect([...new Uint8Array(send.params.data as ArrayBuffer)]).toEqual([2, 3]);

    sock.close();
    expect(w.sent.at(-1)!.method).toBe("ws.close");
    w.deliver({ protocol: PROTOCOL, event: "ws.close", socketId, code: 1000, reason: "", wasClean: true });
    expect(sock.readyState).toBe(3);
    expect(got).toEqual(["open", "msg:12", "close:1000"]);
  });

  it("開けなかったら error と close を出す", async () => {
    const w = fakeWindow();
    const sock = createBridge(w.win).ws.connect("/vnc");
    const got: string[] = [];
    sock.onerror = () => got.push("error");
    sock.onclose = () => got.push("close");
    w.deliver({ protocol: PROTOCOL, id: w.sent[0]!.id, ok: false, error: "多すぎます" });
    await new Promise((r) => setTimeout(r, 0));
    expect(got).toEqual(["error", "close"]);
    expect(sock.readyState).toBe(3);
  });
});
