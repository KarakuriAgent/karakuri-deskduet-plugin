// VNC の WebSocket 中継先（/v1/plugins/deskduet/ws/vnc → deskduet の /websockify）
import type { PluginHelpers, PluginWebSocketResolver } from "@karakuri/plugin-sdk";
import { type DeskduetClient, NotConfiguredError } from "./client.js";
import { websockifyUrl } from "./config.js";

export const VNC_PATH = "/vnc";

export function createWsResolver(client: DeskduetClient, h: PluginHelpers): PluginWebSocketResolver {
  return async (req) => {
    if (req.path !== VNC_PATH) return undefined;
    let conn;
    try {
      conn = await client.conn();
    } catch (e) {
      if (e instanceof NotConfiguredError) throw h.conflict(e.message);
      throw e;
    }
    // deskduet は /websockify も WEB_PASSWORD の Bearer で通す（ブラウザ向けのログイン Cookie は使わない）
    return { url: websockifyUrl(conn.settings.url), headers: { Authorization: `Bearer ${conn.password}` } };
  };
}
