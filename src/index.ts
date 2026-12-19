import type { KarakuriPlugin } from "@karakuri/plugin-sdk";
import { connectionFrom, DeskduetClient } from "./client.js";
import { ConfigError, DEFAULT_MAX_WIDTH, parseSettings, SETTING_FIELDS } from "./config.js";
import { buildRoutes } from "./routes.js";
import { createToolDriver, DesktopTools } from "./tools.js";
import { createWsResolver } from "./ws.js";

const plugin: KarakuriPlugin = {
  setup(ctx) {
    const settings = ctx.settings;
    let tools: DesktopTools | undefined;

    ctx.registerSettings({
      fields: SETTING_FIELDS,
      parse(raw) {
        try {
          return { ...parseSettings(raw) };
        } catch (e) {
          if (e instanceof ConfigError) throw ctx.helpers.invalid(e.message);
          throw e;
        }
      },
      onChange() {
        // 接続先や幅が変わったら、座標の換算をやり直す
        if (tools) tools.view = undefined;
      },
    });

    const client = new DeskduetClient(async () => connectionFrom(await settings.get(), await settings.secret("password")));
    tools = new DesktopTools({
      client,
      adminPassword: () => settings.secret("adminPassword"),
      maxWidth: async () => {
        try {
          return parseSettings(await settings.get()).maxWidth;
        } catch {
          return DEFAULT_MAX_WIDTH;
        }
      },
    });

    ctx.registerToolDriver(createToolDriver(tools));
    ctx.registerRoutes((app) => buildRoutes(app, client, ctx.helpers));
    ctx.registerWebSocketProxy(createWsResolver(client, ctx.helpers));
    ctx.logger.info("deskduet plugin registered");
  },
};

export default plugin;
