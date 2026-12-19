// 設定（接続先・パスワード・画面の幅）
import type { PluginSettingField } from "@karakuri/plugin-sdk";

export const DEFAULT_MAX_WIDTH = 1280;
export const DEFAULT_TIMEOUT_SEC = 30;

export const SETTING_FIELDS: PluginSettingField[] = [
  {
    name: "url",
    label: "deskduet の URL",
    type: "url",
    required: true,
    hint: "例: http://192.168.1.20:6080（LAN / Tailscale 内のアドレス。末尾のパスは RELATIVE_URL_ROOT を使うときだけ）",
  },
  { name: "password", label: "WEB_PASSWORD", type: "secret", required: true, hint: "deskduet の WEB_PASSWORD。暗号化して保管し、画面には渡しません" },
  {
    name: "adminPassword",
    label: "管理者パスワード（sudo）",
    type: "secret",
    hint: "画面で管理者パスワードを求められたときに、Bot が中身を見ずに入力できるようにします。使うたびにあなたの確認が必要です",
  },
  {
    name: "maxWidth",
    label: "Bot に見せる画面の幅（px）",
    type: "number",
    hint: "スクリーンショットをこの幅まで縮めて渡します。座標もこの画像の上で指定します（既定 1280）",
    defaultValue: DEFAULT_MAX_WIDTH,
  },
  { name: "timeoutSec", label: "応答を待つ時間（秒）", type: "number", hint: "画面取得・入力の制限時間（既定 30）", defaultValue: DEFAULT_TIMEOUT_SEC },
];

export interface Settings {
  /** 末尾の / を除いた http(s) の URL */
  url: string;
  maxWidth: number;
  timeoutSec: number;
}

export class ConfigError extends Error {}

function int(v: unknown, def: number, min: number, max: number, label: string): number {
  if (v === undefined || v === null || v === "") return def;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${label}は ${min}〜${max} の整数にしてください`);
  return n;
}

/** 保存前の検査と正規化。URL は空でもよい（まだ設定していない状態） */
export function parseSettings(raw: Record<string, unknown>): Settings {
  const s = typeof raw.url === "string" ? raw.url.trim() : "";
  let url = "";
  if (s) {
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      throw new ConfigError("deskduet の URL が正しくありません");
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new ConfigError("deskduet の URL は http:// か https:// にしてください");
    if (u.username || u.password) throw new ConfigError("URL にユーザー名やパスワードを入れず、WEB_PASSWORD の欄に入れてください");
    if (u.search || u.hash) throw new ConfigError("URL に ? や # は付けないでください");
    url = `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
  }
  return {
    url,
    maxWidth: int(raw.maxWidth, DEFAULT_MAX_WIDTH, 320, 3840, "画面の幅"),
    timeoutSec: int(raw.timeoutSec, DEFAULT_TIMEOUT_SEC, 5, 300, "応答を待つ時間"),
  };
}

/** VNC の WebSocket（/websockify）の URL */
export function websockifyUrl(base: string): string {
  const u = new URL(base);
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
  u.pathname = `${u.pathname.replace(/\/+$/, "")}/websockify`;
  return u.toString();
}
