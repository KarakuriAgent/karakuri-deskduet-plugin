// サイドバーの「デスクトップ」ページ：noVNC でライブ画面を出し、操作権（AI / 人）を切り替える
import RFB from "@novnc/novnc";
import { createBridge } from "./bridge.js";

const bridge = createBridge();
const $ = (id) => document.getElementById(id);
const screenEl = $("screen");
const msgEl = $("msg");
const whoEl = $("who");
const actionEl = $("action");
const takeBtn = $("take");
const giveBtn = $("give");
const hintEl = $("hint");

/** @type {{ mode: string, control: string | null, agentAction: { text: string, agoMs: number } | null, recording: boolean } | undefined} */
let state;
let rfb;
let vncUp = false;
let retryMs = 1000;
let retryTimer;
let hintTimer;
let switching = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function showMsg(text) {
  msgEl.textContent = text || "";
  msgEl.hidden = !text;
}

/** 人が操作してよいか（MODE=person か、人が操作権を持っているとき） */
function personCanAct() {
  return !!state && (state.mode !== "agent" || state.control === "person");
}

function ago(ms) {
  const s = Math.round(ms / 1000);
  if (s < 5) return "たった今";
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.round(s / 60)} 分前`;
  return `${Math.round(s / 3600)} 時間前`;
}

function render() {
  const agentMode = state?.mode === "agent";
  if (!state) {
    whoEl.textContent = "接続中…";
    whoEl.dataset.by = "";
  } else if (!agentMode) {
    whoEl.textContent = "操作できます";
    whoEl.dataset.by = "person";
    whoEl.title = "deskduet が MODE=person なので、操作権の切り替えはありません";
  } else if (state.control === "person") {
    whoEl.textContent = "あなたが操作中";
    whoEl.dataset.by = "person";
    whoEl.title = "AI の入力は止まっています。終わったら「AI に返す」を押します";
  } else {
    whoEl.textContent = "AI 操作中";
    whoEl.dataset.by = "agent";
    whoEl.title = "見るだけです。操作するには「操作を奪う」を押します";
  }
  const a = state?.agentAction;
  actionEl.textContent = a ? `${state.recording ? "● " : ""}${a.text}（${ago(a.agoMs)}）` : state?.recording ? "● 記録中" : "";
  takeBtn.hidden = !agentMode || state.control === "person";
  giveBtn.hidden = !agentMode || state.control !== "person";
  takeBtn.disabled = giveBtn.disabled = switching;
  // 操作権が人にないあいだは、入力を deskduet へ送らない（VNC の入力では操作権は移らないため）
  if (rfb) rfb.viewOnly = !personCanAct();
  screenEl.classList.toggle("view-only", !personCanAct());
}

// ── 状態（long poll） ──
async function pollState() {
  let lastId;
  let errMs = 1000;
  for (;;) {
    try {
      const s = await bridge.api(lastId === undefined ? "/state" : `/state?id=${lastId}`);
      const first = !state;
      state = switching ? { ...s, control: state?.control ?? s.control } : s;
      lastId = s.id;
      errMs = 1000;
      render();
      if (first && !rfb) connect();
    } catch (e) {
      state = undefined;
      lastId = undefined;
      render();
      showMsg(`deskduet に接続できません：${e.message}`);
      await sleep(errMs);
      errMs = Math.min(errMs * 2, 15000);
    }
  }
}

async function setControl(by) {
  if (switching) return;
  switching = true;
  render();
  try {
    const r = await bridge.api("/control", "PUT", { by });
    if (state) state.control = r.by;
    if (r.by === "person") setTimeout(() => rfb?.focus(), 0);
  } catch (e) {
    bridge.notify(`切り替えられませんでした：${e.message}`, "error").catch(() => {});
  } finally {
    switching = false;
    render();
  }
}
takeBtn.addEventListener("click", () => setControl("person"));
giveBtn.addEventListener("click", () => setControl("agent"));

// AI が操作中に画面を触ったら、奪い方を知らせる（入力は deskduet へ送らない）
screenEl.addEventListener(
  "pointerdown",
  () => {
    if (personCanAct() || !state) return;
    hintEl.hidden = false;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => (hintEl.hidden = true), 2500);
  },
  { capture: true },
);

// ── VNC ──
function connect() {
  clearTimeout(retryTimer);
  if (rfb) {
    const old = rfb;
    rfb = undefined;
    try {
      old.disconnect();
    } catch {
      // すでに切れている
    }
  }
  showMsg("画面に接続しています…");
  vncUp = false;
  const sock = bridge.ws.connect("/vnc", ["binary"]);
  const r = new RFB(screenEl, sock, { shared: true });
  rfb = r;
  r.scaleViewport = true;
  r.resizeSession = false;
  r.background = "#000";
  r.qualityLevel = 6;
  r.compressionLevel = 2;
  r.viewOnly = !personCanAct();
  r.addEventListener("connect", () => {
    if (rfb !== r) return;
    vncUp = true;
    retryMs = 1000;
    showMsg("");
  });
  r.addEventListener("disconnect", () => {
    if (rfb !== r) return;
    rfb = undefined;
    const wasUp = vncUp;
    vncUp = false;
    showMsg(wasUp ? "画面との接続が切れました。つなぎ直しています…" : "画面に接続できませんでした。つなぎ直しています…");
    retryTimer = setTimeout(connect, wasUp ? 1000 : retryMs);
    if (!wasUp) retryMs = Math.min(retryMs * 2, 30000);
  });
  r.addEventListener("securityfailure", (e) => showMsg(`VNC の認証に失敗しました：${e.detail?.reason ?? ""}`));
  r.addEventListener("credentialsrequired", () => showMsg("VNC がパスワードを求めています（deskduet の /websockify は通常求めません）"));
}

$("reconnect").addEventListener("click", () => {
  retryMs = 1000;
  connect();
});

// ── テーマ ──
bridge
  .getContext()
  .then((c) => (document.documentElement.dataset.theme = c.theme))
  .catch(() => {});
bridge.onThemeChange((t) => (document.documentElement.dataset.theme = t));

render();
pollState();
