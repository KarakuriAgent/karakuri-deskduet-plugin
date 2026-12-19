# karakuri-deskduet-plugin

[karakuri](https://github.com/KarakuriAgent/karakuri) の Bot に、別の PC で動く Linux デスクトップを操作させる外部プラグインです。デスクトップは [deskduet](https://github.com/fcwu/deskduet) の Docker コンテナで、karakuri 本体の Mac とは切り離して動かします。

- Bot が画面を見ながら、クリック・入力・キー・スクロール・コマンド実行でデスクトップを操作します（Computer Use）
- サイドバーの「デスクトップ」で、ライブ画面（noVNC）を見られます。外出先でも karakuri のログイン越しに見られます
- 「操作を奪う」で AI の入力を止めて自分で操作し、「AI に返す」で戻します。奪っている間、Bot の入力の道具はエラーになり、画面を見て待ちます
- deskduet の URL と `WEB_PASSWORD` は karakuri のサーバーだけが持ち、画面（ブラウザ）には渡しません

## deskduet を立てる（別の Ubuntu）

[`docker-compose.yml`](docker-compose.yml) を置き、同じフォルダの `.env` に次を書いて `docker compose up -d` します。

```sh
WEB_PASSWORD=<長いランダムな文字列>
DESK_PASSWORD=<デスクトップのユーザーの sudo 用>
```

- `MODE=agent`：AI が操作し、人がいつでも奪える使い方です
- イメージのタグはバージョンを固定します（例: `8.1.0-ubuntu-26.04-labwc`）。軽いのは `labwc`、窓の位置（`desktop_windows`）が要るなら `xfce4`
- `RESOLUTION` で画面の大きさを固定します。deskduet のページをブラウザで直接開くと、既定では窓に合わせて画面の大きさが変わり、Bot の座標がずれるためです
- ポート 6080 は LAN / Tailscale のアドレスだけで待ち受け、インターネットには出しません。VNC の 5900 と WebRTC の 8443/udp は出しません
- 日本語の表示・入力が足りなければ、`fonts-noto-cjk` を足した派生イメージを作ります

## 入れ方

1. 設定の「プラグイン」で、Git URL に `https://github.com/0235-jp/karakuri-deskduet-plugin.git` を入れて導入します
2. このプラグインの「プラグイン設定」で、次を入れます
   - **deskduet の URL**：`http://<Ubuntu のアドレス>:6080`
   - **WEB_PASSWORD**：`.env` に書いたもの（暗号化して保管します）
   - **管理者パスワード（sudo）**（任意）：画面で管理者パスワードを求められたときに、Bot が中身を見ずに入力するためのもの。`.env` の `DESK_PASSWORD` と同じ値です
   - **Bot に見せる画面の幅**：スクリーンショットをこの幅まで縮めます（既定 1280）
3. Bot の編集画面で、使う道具（`desktop_*`）を選びます
4. サイドバーの「デスクトップ」で、画面が出ることを確かめます

## 道具

| 道具 | 内容 | 既定 |
|---|---|---|
| `desktop_screenshot` | 画面を画像で見る | 許可 |
| `desktop_click` / `desktop_move` / `desktop_drag` / `desktop_scroll` | マウス | 許可 |
| `desktop_key` / `desktop_type` | キー・文字入力（日本語も可） | 許可 |
| `desktop_wait` | 画面が変わる・落ち着くまで待つ | 許可 |
| `desktop_windows` | 開いている窓の一覧 | 許可 |
| `desktop_exec` | デスクトップのユーザーでコマンドを実行 | 自動判定 |
| `desktop_read_file` / `desktop_write_file` | ホームのファイルを読む・書く | 許可 / 自動判定 |
| `desktop_type_admin_password` | 保存した管理者パスワードを、フォーカスのある欄に入力する | **毎回確認（緩められません）** |

- **座標は、最後に見せたスクリーンショット画像のピクセル** で指定します。プラグインが実際の画面のピクセルに直して deskduet へ送ります（例：1920x1080 の画面を 1280x720 で見せたら 1.5 倍）。画像の外を指したときは送らずにエラーにします
- 人が操作を奪っている間、入力・`desktop_exec`・`desktop_write_file` は「人が操作中」というエラーで返ります。画面を見る・待つ・読む道具は使えます。Bot が自分で操作を取り戻す手段はありません
- 入力の道具の `note` は、deskduet の記録（アクティビティログ）に理由として残ります
- `desktop_type_admin_password` は、Bot の設定で「許可」にしても毎回あなたの確認が入ります。確認の画面には、何のために求められているか（`purpose`）が出ます。パスワードはモデルにも道具の結果にも出しません。前に出ている窓がブラウザのときは入力しません（Web ページの偽の欄に入れさせないため）

## 画面（サイドバーの「デスクトップ」）

- 上のバーに「AI 操作中 / あなたが操作中」と、AI の最後の操作を出します
- AI 操作中は見るだけです。画面を触っても deskduet には送りません。操作するときは「操作を奪う」を押します（deskduet は VNC からの入力だけでは操作権を移さないため、先に切り替えてから入力を通します）
- 終わったら「AI に返す」を押します。deskduet のページを直接開いて奪った・返した場合も、ここに反映します

## 気をつけること

- `desktop_exec` はデスクトップの端末と同じことができます。コンテナは壊れても作り直せる前提で使い、大事なアカウントにログインしたままにしないでください
- 入力した文字は既定では記録しません（`RECORD_TEXT=false`、文字数だけ）。ただし画面の録画には映ったものが残ります。管理者パスワードを使うなら `RECORD_TEXT` は `false` のままにしてください
- ライブ画面は VNC（noVNC）です。WebRTC の映像・音声は karakuri のログイン越しには通らないので使いません

## しくみ

- 道具と画面の API は deskduet の HTTP Agent API（`/api/screenshot`・`/api/input`・`/api/wait`・`/api/windows`・`/api/control`・`/api/state`）と MCP（`/api/mcp` の `exec`・`read_file`・`write_file`）を、`Authorization: Bearer <WEB_PASSWORD>` で呼びます
- ライブ画面は、karakuri 本体のプラグイン向け WebSocket 中継（`/v1/plugins/deskduet/ws/vnc`）を通して deskduet の `/websockify` につなぎます。画面の iframe は親画面とのブリッジ（`ws.open` / `ws.send` / `ws.close`）でこれを使います
- noVNC（MPL-2.0）は `ui/desktop.html` に埋め込んでいます（ライセンスは [`ui/THIRD_PARTY_LICENSES.txt`](ui/THIRD_PARTY_LICENSES.txt)）

## 開発

```sh
npm install
npm run typecheck
npm test
npm run build:ui   # ui-src/ を変えたら。ui/desktop.html を作り直す
```

karakuri のリポジトリが隣（`../karakuri`）にある前提です。画面のもとは `ui-src/`、`ui/desktop.html` は生成物ですがコミットします（導入時にビルドしないため）。
