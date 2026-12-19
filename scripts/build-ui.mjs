// ui-src/desktop.js（noVNC を含む）を 1 本の IIFE にまとめ、ui/desktop.html に直接埋め込む。
// プラグイン画面は allow-same-origin なしの iframe なので、別ファイルの読み込み（Cookie なし・
// モジュールの CORS）に頼らず、HTML 1 枚で完結させる
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// noVNC 1.5 以降の core/util/browser.js にあるトップレベル await を外す（IIFE では使えないため）。
// H.264 の対応確認は裏で済ませ、終わったら値を入れる（deskduet の VNC は H.264 を使わない）
const TLA = "supportsWebCodecsH264Decode = await _checkWebCodecsH264DecodeSupport();";
const noTopLevelAwait = {
  name: "novnc-no-tla",
  setup(b) {
    b.onLoad({ filter: /novnc[\\/]core[\\/]util[\\/]browser\.js$/ }, (args) => {
      const src = readFileSync(args.path, "utf8");
      if (!src.includes(TLA)) throw new Error("noVNC の browser.js が想定と違います。build-ui.mjs を直してください");
      return {
        contents: src.replace(TLA, "_checkWebCodecsH264DecodeSupport().then((v) => { supportsWebCodecsH264Decode = v; }, () => {});"),
        loader: "js",
      };
    });
  },
};

const novncPkg = JSON.parse(readFileSync(join(root, "node_modules/@novnc/novnc/package.json"), "utf8"));
const out = await build({
  entryPoints: [join(root, "ui-src/desktop.js")],
  bundle: true,
  format: "iife",
  minify: true,
  target: "es2020",
  write: false,
  legalComments: "none",
  plugins: [noTopLevelAwait],
  banner: { js: `/* noVNC ${novncPkg.version} (MPL-2.0, https://github.com/novnc/noVNC) と pako (MIT) を含みます。ライセンスは ui/THIRD_PARTY_LICENSES.txt */` },
});
let js = out.outputFiles[0].text;
// HTML に埋め込むので、</script を閉じタグと誤認させない
js = js.replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
const html = readFileSync(join(root, "ui-src/desktop.html"), "utf8");
if (!html.includes("<!-- BUNDLE -->")) throw new Error("ui-src/desktop.html に <!-- BUNDLE --> がありません");
const page = html.replace("<!-- BUNDLE -->", () => `<script>\n${js}</script>`);
writeFileSync(join(root, "ui/desktop.html"), `<!-- このファイルは npm run build:ui で ui-src/ から作ります。直接編集しないでください -->\n${page}`);

const lic = [
  `noVNC ${novncPkg.version}\n${"=".repeat(20)}\n${readFileSync(join(root, "node_modules/@novnc/novnc/LICENSE.txt"), "utf8")}`,
  `pako (vendored in noVNC)\n${"=".repeat(20)}\n${readFileSync(join(root, "node_modules/@novnc/novnc/vendor/pako/LICENSE"), "utf8")}`,
].join("\n\n");
writeFileSync(join(root, "ui/THIRD_PARTY_LICENSES.txt"), lic);
console.log(`ui/desktop.html: ${(page.length / 1024).toFixed(0)} KiB`);
