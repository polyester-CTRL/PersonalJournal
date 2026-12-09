# Personal Journal

Cloudflare Workers と D1 で動く、管理者が1人の個人ブログです。スマホで短文を入力できます。Markdown記事は下書きの保存、プレビュー、公開、編集、削除ができます。公開サイトでは Astro SSR を使い、タイムライン、タグ、RSS を提供します。

公開構成では外部連合を無効にします。ローカル PoC では Fedify による連合処理を試せます。

## ローカルセットアップ

Node.js 26.14.0 と pnpm 10.32.1 を使用します。

```sh
npm install --global pnpm@10.32.1
pnpm install --frozen-lockfile
pnpm build
pnpm dev:preview
```

`dev:preview` が表示する2つのループバック URL から、管理画面と公開サイトを試せます。プレビューで使うテスト用の署名鍵と一時 D1 は、終了時に削除されます。

データが残るローカル D1 を使う場合は、ビルド後に `pnpm db:migrate` を実行し、`pnpm dev:public` と `pnpm dev:admin` を別々のシェルで実行します。既定の URL は公開側が `http://localhost:4321`、管理側が `http://localhost:8787` です。通常の管理 Worker の API には Cloudflare Access の有効な JWT が必要です。

## Cloudflare へのデプロイ

公開 Worker と管理 Worker を同じアカウントにデプロイし、同じ D1 を接続します。Cloudflare で有効なゾーンと、Workers、D1、Zero Trust を設定できる権限が必要です。以下の `blog.example.com`、`write.example.com`、`journal-prod` は自分の環境の値に置き換えてください。ステージングを用意する場合は、本番とは別の Worker 名、ホスト、D1、Access アプリを使ってください。

### 1. D1 と管理ホストの Access を設定する

リポジトリのルートで依存関係をインストールした後、Wrangler にログインして対象アカウントを確認します。同じ用途の D1 がすでにあれば、そのデータベースを使います。

```sh
pnpm exec wrangler login
pnpm exec wrangler whoami
pnpm exec wrangler d1 list
```

新規デプロイで対象の D1 が存在しない場合は、`pnpm exec wrangler d1 create journal-prod` を実行し、作成したデータベースの ID を控えます。

管理 Worker を公開する前に、Zero Trust の **Access controls → Applications** で、管理ホスト全体を対象にした Self-hosted アプリを作成します。ログインを許可する管理者のメールアドレスで Allow ポリシーを設定し、Bypass は設定しません。チームドメインと、そのアプリの Application Audience（AUD）を控えます。公開ブログのホストはこの Access アプリの対象に含めません。 [Cloudflare Access の設定手順](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)

### 2. Wrangler の設定を更新する

[`apps/public/wrangler.jsonc`](apps/public/wrangler.jsonc) と [`apps/worker-admin/wrangler.jsonc`](apps/worker-admin/wrangler.jsonc) のローカル用設定をデプロイ先に合わせます。アカウント、DNS、Worker の既存ルートを確認し、競合のないホストを選んでください。

| 設定 | 公開 Worker | 管理 Worker |
| --- | --- | --- |
| `name` | 公開 Worker の名前 | 管理 Worker の別名 |
| `d1_databases[0]` | `binding` は `DB`。対象 D1 の名前と ID を設定 | 同じ名前と ID を設定し、`migrations_dir` を維持 |
| `routes` | `[{"pattern":"blog.example.com","custom_domain":true}]` | `[{"pattern":"write.example.com","custom_domain":true}]` |
| `vars.BASE_URL` | `https://blog.example.com` | 公開 Worker と同じ URL |
| `vars.ADMIN_ORIGIN` | — | `https://write.example.com` |
| `vars.ACCESS_TEAM_DOMAIN` | — | Access のチームドメイン。`https://` や末尾の `/` は付けない |
| `vars.ACCESS_AUD` | — | 管理ホスト用の Access アプリの AUD |
| `vars.FEDERATION_ENABLED` | `"false"` | `"false"` |
| `workers_dev`、`preview_urls` | どちらも `false` | どちらも `false` |

`BASE_URL` と `ADMIN_ORIGIN` に末尾の `/` は付けません。管理者メールは次の手順で Worker の Secret として設定します。実際の認証情報をリポジトリに含めないでください。 [Workers の Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/) · [Access の AUD と JWT](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/)

### 3. ビルドとデプロイを実行する

まずビルドして、両 Worker のデプロイ設定を dry run で確認します。公開側は Astro が生成する設定を使います。管理側の設定ファイルと公開側の生成済み設定ファイルで、Worker 名、ホスト、D1 の名前と ID が意図した値になっていることを確認してから次に進みます。

```sh
pnpm build
pnpm exec wrangler deploy --dry-run --config apps/worker-admin/wrangler.jsonc
pnpm exec wrangler deploy --dry-run --config apps/public/dist/server/wrangler.json
```

既存の D1 にデータがある場合は、マイグレーション前に `pnpm exec wrangler d1 export journal-prod --remote --output backups/journal-prod.sql --config apps/worker-admin/wrangler.jsonc` でバックアップを取得します。先に `backups/` を作成し、SQL ダンプは機密データとして保管してください。 [D1 のコマンドリファレンス](https://developers.cloudflare.com/d1/cli-commands/)

マイグレーションを適用し、Access を設定した管理 Worker からデプロイします。`secret put` の入力には、Allow ポリシーで許可したメールアドレスを指定します。最後に公開 Worker をデプロイします。

```sh
pnpm exec wrangler d1 migrations apply journal-prod --remote --config apps/worker-admin/wrangler.jsonc
pnpm exec wrangler deploy --config apps/worker-admin/wrangler.jsonc
pnpm exec wrangler secret put ACCESS_ALLOWED_EMAIL --config apps/worker-admin/wrangler.jsonc
pnpm exec wrangler deploy --config apps/public/dist/server/wrangler.json
```

### 4. デプロイ結果を確認する

- 公開ホストで `/` と `/rss.xml` が表示され、`/.well-known/webfinger` が `404` を返すことを確認します。
- 未認証のブラウザで管理ホストの `/`、`/sw.js`、`/api/v1/me` を開き、Access のログインに転送されるか、アクセスを拒否されることを確認します。管理 Worker の `workers.dev` とプレビュー URL が無効であることも確認します。
- 許可した管理者でログインし、管理画面が表示されて `/api/v1/me` が成功することを確認します。投稿・編集・削除と公開サイトへの反映は、まずステージングで試します。

## 検証

```sh
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:poc
pnpm test:integration
pnpm exec playwright install chromium
pnpm test:e2e
pnpm audit --audit-level high
```

PoC、統合テスト、E2E テストでは、ローカルの workerd と Chromium が使うループバック接続が必要です。Cloudflare アカウントや外部の連合サーバーは不要です。

Mastodon と Misskey を実際に起動して連合を試験する手順は、[ローカル実インスタンス連合試験](tests/federation-local/README.md) を参照してください。
