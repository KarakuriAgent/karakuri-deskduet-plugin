// 親画面（karakuri）とのブリッジ。@karakuri/plugin-sdk/ui と同じやりとりを、依存なしで書いたもの
// api.request と、WebSocket 中継（ws.open / ws.send / ws.close）を使う

export const PROTOCOL = "karakuri:plugin:v1";

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

/**
 * @param {{ parent: { postMessage(m: unknown, o: string): void }, addEventListener(t: string, f: (e: MessageEvent) => void): void }} win
 */
export function createBridge(win = window, timeoutMs = 30000) {
  let seq = 0;
  let sockSeq = 0;
  const pending = new Map();
  const sockets = new Map();
  const themeListeners = new Set();

  win.addEventListener("message", (e) => {
    if (e.source !== win.parent) return;
    const m = e.data;
    if (!m || typeof m !== "object" || m.protocol !== PROTOCOL) return;
    if (m.event === "theme.changed") {
      for (const fn of themeListeners) fn(m.theme);
      return;
    }
    if (typeof m.event === "string" && m.event.startsWith("ws.")) {
      const s = sockets.get(m.socketId);
      if (s) s._event(m);
      return;
    }
    if (m.id === undefined) return;
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    m.ok ? p.resolve(m.result) : p.reject(new Error(m.error || "失敗しました"));
  });

  function call(method, params) {
    return new Promise((resolve, reject) => {
      const id = "r" + ++seq;
      const timer = setTimeout(() => {
        if (pending.delete(id)) reject(new Error("時間切れです"));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      win.parent.postMessage({ protocol: PROTOCOL, id, method, params }, "*");
    });
  }

  /** WebSocket と同じように使える、親画面を通した接続（noVNC の RFB にそのまま渡せる） */
  class BridgeSocket {
    constructor(path, protocols) {
      this.socketId = "s" + ++sockSeq + "_" + Math.random().toString(36).slice(2, 8);
      this.url = path;
      this.readyState = CONNECTING;
      this.protocol = "";
      this.binaryType = "arraybuffer";
      this.onopen = null;
      this.onmessage = null;
      this.onclose = null;
      this.onerror = null;
      this._listeners = { open: new Set(), message: new Set(), close: new Set(), error: new Set() };
      sockets.set(this.socketId, this);
      call("ws.open", { socketId: this.socketId, path, protocols: protocols || [] }).catch((err) => {
        this._fire("error", { type: "error", message: err.message });
        this._closed(1006, err.message, false);
      });
    }
    addEventListener(type, fn) {
      this._listeners[type]?.add(fn);
    }
    removeEventListener(type, fn) {
      this._listeners[type]?.delete(fn);
    }
    send(data) {
      if (this.readyState !== OPEN) throw new Error("WebSocket は開いていません");
      let payload = data;
      // noVNC は送信バッファの一部を Uint8Array で渡すので、切り出して ArrayBuffer にする
      if (ArrayBuffer.isView(data)) payload = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      else if (!(typeof data === "string" || data instanceof ArrayBuffer)) throw new TypeError("文字列か ArrayBuffer を送ってください");
      call("ws.send", { socketId: this.socketId, data: payload }).catch(() => {});
    }
    close(code, reason) {
      if (this.readyState === CLOSING || this.readyState === CLOSED) return;
      this.readyState = CLOSING;
      const params = { socketId: this.socketId };
      if (code !== undefined) params.code = code;
      if (reason !== undefined) params.reason = reason;
      const done = () => this._closed(code ?? 1000, reason ?? "", false);
      // 親から ws.close が届かなくても、少し待って閉じたことにする
      call("ws.close", params).then(() => setTimeout(done, 3000), done);
    }
    _fire(type, ev) {
      const h = this["on" + type];
      if (typeof h === "function") h.call(this, ev);
      for (const fn of this._listeners[type]) fn.call(this, ev);
    }
    _closed(code, reason, wasClean) {
      if (this.readyState === CLOSED) return;
      this.readyState = CLOSED;
      sockets.delete(this.socketId);
      this._fire("close", { type: "close", code, reason, wasClean });
    }
    _event(m) {
      switch (m.event) {
        case "ws.open":
          if (this.readyState !== CONNECTING) return;
          this.readyState = OPEN;
          this.protocol = m.protocolName || "";
          this._fire("open", { type: "open" });
          break;
        case "ws.message":
          if (this.readyState !== OPEN) return;
          this._fire("message", { type: "message", data: m.data });
          break;
        case "ws.error":
          this._fire("error", { type: "error" });
          break;
        case "ws.close":
          this._closed(m.code ?? 1006, m.reason ?? "", !!m.wasClean);
          break;
      }
    }
  }
  BridgeSocket.CONNECTING = CONNECTING;
  BridgeSocket.OPEN = OPEN;
  BridgeSocket.CLOSING = CLOSING;
  BridgeSocket.CLOSED = CLOSED;

  return {
    call,
    async api(path, method = "GET", body) {
      const r = await call("api.request", { method, path, body });
      if (!r.ok) {
        const e = r.body && r.body.error;
        throw new Error((e && (e.message || e)) || "HTTP " + r.status);
      }
      return r.body;
    },
    getContext: () => call("host.getContext"),
    notify: (message, kind = "info") => call("host.notify", { message, kind }),
    onThemeChange(fn) {
      themeListeners.add(fn);
    },
    ws: { connect: (path, protocols) => new BridgeSocket(path, protocols) },
  };
}
