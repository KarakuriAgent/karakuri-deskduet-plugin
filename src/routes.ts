// 画面（iframe）から呼ぶ認証付き API（/v1/plugins/deskduet/api/*）
// 接続先 URL と WEB_PASSWORD は画面へ渡さず、ここで deskduet へ中継する
import type { PluginAuthedRouter, PluginHelpers } from "@karakuri/plugin-sdk";
import { type DeskduetClient, DeskduetError, type DeskState, NotConfiguredError, TakenOverError } from "./client.js";

/** long poll を打ち切る時間。画面側のブリッジの時間切れ（30 秒）より短くする */
export const STATE_POLL_MS = 20_000;

/** 画面に見せる形（設定の中身は出さない） */
export function stateView(s: DeskState) {
  const a = s.agent_action;
  return {
    id: s.id,
    width: s.width,
    height: s.height,
    mode: s.config?.mode ?? (s.control ? "agent" : "person"),
    control: s.control,
    recording: s.recording,
    agentAction: a ? { text: a.text, agoMs: a.ago_ms } : null,
  };
}

export function buildRoutes(app: PluginAuthedRouter, client: DeskduetClient, h: PluginHelpers): void {
  const wrap = (e: unknown): never => {
    if (e instanceof NotConfiguredError) throw h.conflict(e.message);
    if (e instanceof TakenOverError) throw h.conflict(e.message);
    if (e instanceof DeskduetError) throw h.upstream(e.message);
    throw e;
  };

  /** 状態。?id= を付けると、変化があるまで最大 20 秒待ってから返す */
  app.get("/state", async (c) => {
    const raw = c.req.query("id");
    const id = raw !== undefined && /^-?\d+$/.test(raw) ? Number(raw) : undefined;
    try {
      if (id === undefined) return c.json(stateView(await client.state()));
      try {
        return c.json(stateView(await client.state({ id, timeoutMs: STATE_POLL_MS })));
      } catch (e) {
        // 変化がないまま時間切れになったら、今の状態を返す
        if (e instanceof DeskduetError && e.timedOut) return c.json(stateView(await client.state()));
        throw e;
      }
    } catch (e) {
      return wrap(e);
    }
  });

  app.get("/control", async (c) => {
    try {
      return c.json({ by: await client.control() });
    } catch (e) {
      return wrap(e);
    }
  });

  /** 操作を奪う（person）・AI に返す（agent） */
  app.put("/control", async (c) => {
    const body = (await c.req.json().catch(() => undefined)) as { by?: unknown } | undefined;
    const by = body?.by;
    if (by !== "agent" && by !== "person") throw h.invalid('by は "agent" か "person" にしてください');
    try {
      return c.json({ by: await client.setControl(by) });
    } catch (e) {
      if (e instanceof DeskduetError && e.status === 404) throw h.conflict("この deskduet は MODE=person なので、操作権の切り替えはありません");
      return wrap(e);
    }
  });
}
