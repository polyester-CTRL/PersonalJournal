# Cloudflareデプロイ・運用手順

Personal Journalのデプロイと運用を扱う。仕様は `SPEC.md` を参照する。Codexはこの手順書を実装に合わせて具体化する。既存環境では、記載したコマンドをそのまま実行しない。

## 現在の構成と本番デプロイの条件

- `apps/worker-admin/wrangler.jsonc` と `apps/public/wrangler.jsonc` はローカル用。環境ごとに Worker 名と D1 ID を分ける。現在のビルドでは両 Worker に D1 と Static Assets を接続する。
- `apps/poc/wrangler.jsonc` はテスト鍵を使うローカル試験用。外部連合の接続先の安全性を確認するまでは、本番デプロイに進まない。以下に示す DO・Queues・Cron は連合を再開する際の構成案。
- `ACCESS_TEAM_DOMAIN` にはスキームを含まない `<team>.cloudflareaccess.com` を指定する。同じ環境の `ACCESS_AUD` と `ACCESS_ALLOWED_SUBJECT` または `ACCESS_ALLOWED_EMAIL` を設定する。実ホストと `ADMIN_ORIGIN` を一致させ、ホスト全体に Access を先に設定する。
- CI は `.github/workflows/ci.yml`。実環境の設定と検証が揃ってから、承認付きの CD ジョブを追加する。

## バックアップと別 DB への復元

投稿を持ち出すには、管理画面から JSON または Markdown でエクスポートする。運用環境の復元には D1 の SQL ダンプと、別に保管した Actor 鍵を使う。

ページ分割に対応した管理 Worker を配備する前に、対象 D1 に `0003_post_export.sql` を適用する。開発環境では `pnpm db:migrate` を実行する。Worker を旧版に戻す場合、追加したエクスポート用テーブルとトリガーは残せる。

`0004_admin_list.sql` は管理一覧用の部分インデックスを追加する。ステージングで適用所要時間を確認してから配備する。Worker のロールバック時もインデックスは残せる。

```sh
pnpm exec wrangler d1 export <SOURCE_D1> --remote --output <PRIVATE_BACKUP.sql> --config <SOURCE_ADMIN_CONFIG>
pnpm exec wrangler d1 execute <EMPTY_RESTORE_D1> --remote --file <PRIVATE_BACKUP.sql> --config <RESTORE_ADMIN_CONFIG>
```

長文の本文と生成 HTML を保存している場合、ダンプ内の1つの `INSERT` 文が D1 の 100,000 バイト上限を超えることがある。`SQLITE_TOOBIG` が出たら、アクセスを制限した作業場所で、信頼できる Wrangler の D1 ダンプから別の復元用 SQL を生成する。新しい空の専用 D1 を使って再試行する。

```sh
node scripts/prepare-d1-restore.mjs <PRIVATE_BACKUP.sql> <NEW_PRIVATE_RESTORE.sql>
pnpm exec wrangler d1 execute <EMPTY_RESTORE_D1> --remote --file <NEW_PRIVATE_RESTORE.sql> --config <RESTORE_ADMIN_CONFIG>
```

復元用 SQL も元のバックアップと同じ機密データを含む。変換スクリプトは標準の Wrangler SQL ダンプをメモリに読み込む。ローカルでは 64 KiB の長文、履歴、下書き、タグ、配送 ID、外部キーを照合済み。クラウドの復元先でも同じ検査を実施する。

バックアップは暗号化し、復元先は空の専用 DB を使う。連合を停止したまま投稿件数、下書きの非公開、配送 ID・未処理件数を確認する。旧環境を停止し、切り替え中の投稿を保全してから復元先を接続する。Worker コードのロールバックには `pnpm exec wrangler rollback <VERSION_ID> --config <WORKER_CONFIG>` を使う。D1 の変更は別に復元する。

[D1 コマンド](https://developers.cloudflare.com/d1/wrangler-commands/) / [Worker のロールバック](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)

## 1. 所有者が指定する値・事前条件

| 項目 | 値（未確定） |
|---|---|
| GitHubリポジトリ | 所有者指定 / 既存の作業ディレクトリ |
| Cloudflare account | 所有者指定・Workers Freeであること |
| 公開ホスト | example.com（例。実ドメインに置換） |
| 管理ホスト | write.example.com（例） |
| Actor username | me（例。確定後固定） |
| 表示名・概要 | 所有者指定、なければ暫定表示 |
| 管理者メール/IdP | 所有者指定、Allow policyに登録 |
| Access team domain / audience | Access application作成後に取得 |
| ステージングホスト | 所有者指定、本番と別Actor・鍵 |
| 外部連合テスト | 所有者が利用を許可したMastodon/Misskey環境 |
| R2画像機能 | 初期OFF。課金契約を伴う有効化は別途承認 |

未指定の実ドメイン・アカウント・認証情報を推測しない。既存の認証済みWrangler環境があるか確認し、なければ所有者に `wrangler login` または最小権限のAPI tokenの設定を依頼する。トークンはチャットやgitに貼らせず、環境変数/Secret経由とする。アカウント・DNS・本番公開の権限が不足する場合もローカル作業は続ける。課金プラン変更、既存DNS上書き、外部送信テスト先の勝手な選択は禁止。

## 2. リソースと設定

| リソース | 例 | Binding / 配置 |
|---|---|---|
| Public Worker | journal-public | D1 `DB`、DO `FEDERATION`（cross-script）、assets |
| Admin Worker | journal-admin | D1 `DB`、DO `FEDERATION`、Queue `DELIVERY_QUEUE`、assets、Secrets |
| D1 | journal-prod | 両Worker。ステージングは別DB |
| Durable Object | FederationProcessor | SQLite-backed、Admin側export |
| Queue | journal-delivery | producer/consumer Admin側 |
| KV (optional) | journal-federation-cache | Fedifyのキャッシュ用 |
| R2 (optional) | journal-media-private / journal-media-public | 承認後のみ |
| Cron | */15 * * * * | Admin側・UTC |

環境ごとにWrangler設定を作り、bindingsなど `env` に継承されない項目も明示する。Astro/Vite adapterが生成した設定に従い、最終生成物にbindingやrouteがあることをdry runで確認する。次のAdmin側設定を例とし、実際のID、互換日付、ビルド出力、必要なadapter設定は実装時に確定する。

```jsonc
{
  "$schema": "node_modules/wrangler/config-schema.json",
  "name": "journal-admin",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-03",
  "compatibility_flags": ["nodejs_compat"],
  "workers_dev": false,
  "preview_urls": false,
  "routes": [{"pattern":"write.example.com","custom_domain":true}],
  "assets": {"directory":"../admin/dist","binding":"ASSETS","not_found_handling":"single-page-application","run_worker_first":["/api/*"]},
  "d1_databases": [{"binding":"DB","database_name":"journal-prod","database_id":"REPLACE_WITH_REAL_ID","migrations_dir":"../../packages/db/migrations"}],
  "durable_objects": {"bindings":[{"name":"FEDERATION","class_name":"FederationProcessor"}]},
  "migrations": [{"tag":"v1","new_sqlite_classes":["FederationProcessor"]}],
  "queues": {
    "producers":[{"binding":"DELIVERY_QUEUE","queue":"journal-delivery"}],
    "consumers":[{"queue":"journal-delivery","max_batch_size":1,"max_retries":3}]
  },
  "triggers": {"crons":["*/15 * * * *"]},
  "observability": {"enabled":true},
  "vars": {
    "BASE_URL":"https://example.com",
    "ADMIN_ORIGIN":"https://write.example.com",
    "ACTOR_USERNAME":"me",
    "FEDERATION_ENABLED":"false",
    "MEDIA_ENABLED":"false",
    "DAILY_DELIVERY_BUDGET":"2000"
  }
}
```

Adminホスト全体をAccessで保護することが前提。SPA fallbackで `/api/*` がHTMLにならないよう確認。実際のWranglerスキーマでpreview設定キー等を確認し、ダッシュボードでも代替ホスト・カスタムドメインpreviewが無効であることを検証する。Public側cross-script binding例: `{"name":"FEDERATION","class_name":"FederationProcessor","script_name":"journal-admin"}`。実際にはAstro adapterの設定に組み込む。Publicにも `FEDERATION_ENABLED` を設定し、初期はfalse。両者の設定不一致はfail closed。DOの無料枠のCPU時間を確認する前に `limits.cpu_ms` を変更しない。

### 環境変数・Secrets

- vars: `BASE_URL`, `ADMIN_ORIGIN`, `ACTOR_USERNAME`, `SITE_NAME`, `SITE_DESCRIPTION`, `SITE_TIMEZONE`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `FEDERATION_ENABLED`, `MEDIA_ENABLED`, `DAILY_DELIVERY_BUDGET`。
- secrets（Admin/Coreのみ）: `ACCESS_ALLOWED_SUBJECT` または `ACCESS_ALLOWED_EMAIL`, `ACTOR_PRIVATE_KEY`（選択した安全な鍵形式）。公開鍵は非秘密だがAdmin/Coreで管理してActor応答へ反映する。鍵サイズとSecret上限を確認する。
- CI secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`（必要に応じvars）。アカウント全権限のGlobal API Keyを使わない。用途別最小権限。Secretの値や認証JWTを出力しない。
- `.dev.vars.example` はダミー値のみ、`.dev.vars*`/`.env*` の実値とバックアップをgitignore。ローカルテスト専用認証は本番に入れない。

## 3. 実装・ローカル検証

1. 既存リポジトリ調査、バージョン固定、lockfile作成。READMEにセットアップを書き、`pnpm install --frozen-lockfile` がCIで通るようにする。
2. `pnpm lint`、`pnpm typecheck`、`pnpm test`、`pnpm test:integration`、`pnpm build`、`pnpm test:e2e` を実装。テストが未作成なら先に追加。
3. D1の初期migrationと開発seed（テスト用の短文・記事のみ）を用意。ローカル `pnpm exec wrangler d1 migrations apply <DB_NAME> --local --config <CONFIG>`。実装に合わせパッケージscript化する。テスト環境を本番DBに接続しない。
4. Wrangler dev/adapterの公式dev手順でWorker/DO/Queueを起動し、管理画面・公開サイト・テスト用相手を接続。Playwrightでスマホ幅と通信切断を再現。実際のFree制限のPoCはリモートテストWorkerで行う。
5. `docs/POC_RESULTS.md` と `docs/DECISIONS.md` を作成し、実測・採用したバージョン・代替判断を記録する。

## 4. クラウドリソース作成とステージング

初回ステージングは連合停止の構成で投稿・公開・認証・復元・無料枠を確認する。専用 D1 と公開・管理の2 Worker を使う。Queues・DO・Actor 鍵は連合試験の段階で用意する。

次のコマンドは実際のworkspace、設定ファイルのパス、Wranglerのバージョンに合わせて実行する。実行前にアカウント、環境、対象リソースを表示する。Secretは表示しない。既存リソースを一覧で確認して再利用できるか判断し、同名のリソースを無条件に作り直さない。

```sh
pnpm exec wrangler whoami
pnpm exec wrangler d1 list
# 対象のステージングリソースが存在しない場合のみ
pnpm exec wrangler d1 create journal-staging
# 作成結果のIDを設定に反映してから
pnpm exec wrangler d1 migrations apply journal-staging --remote --config <STAGING_ADMIN_CONFIG>
```

- Free planでの利用可否、追加費用、リソース作成権限を確認。R2 subscriptionの有効化、Paidへの変更は行わない。
- ステージング用のAccess applicationを作成し、管理ホスト全体に適用する。Allowは指定した管理者に限り、Bypassは設定しない。Cloudflare アカウントでログインする場合は、アプリのログイン方法を Cloudflare IdP に限定し、許可するアカウントのメールと Worker の `ACCESS_ALLOWED_EMAIL` を一致させる。Access の保護を確認してから管理ホストを公開する。
- ステージング用Actor鍵を安全に生成し、公開鍵と秘密鍵の対応・復元を確認。秘密鍵を `wrangler secret put ACTOR_PRIVATE_KEY --config <STAGING_ADMIN_CONFIG>` 等で設定（初回のWorker作成が必要なら先に非公開設定で作成）。本番鍵とは別。鍵の保管方法は所有者に引き継ぐ。
- 最初に管理ホストの Access を設定し、管理 Worker、公開 Worker の順で配備する。両方の `workers_dev` と `preview_urls` を無効にする。Custom Domain を割り当てる前に、ゾーンが有効であること、現在のネームサーバー、既存の DNS と Worker ルートを照合する。競合やゾーンの移行が必要なら配備を保留する。
- Astro の公開 Worker で `env.staging` を使う場合、`CLOUDFLARE_ENV=staging` は公開側のビルドにだけ渡す。生成済み `apps/public/dist/server/wrangler.json` はステージング設定が展開されているため、dry-run と配備では `CLOUDFLARE_ENV` を解除し、`--env staging` も付けない。Worker 名・`BASE_URL`・D1 ID を照合してから配備する。

```sh
pnpm build
pnpm exec wrangler deploy --dry-run --config <STAGING_ADMIN_CONFIG>
pnpm exec wrangler deploy --config <STAGING_ADMIN_CONFIG>
# Astro adapterの生成設定に合わせて実行
pnpm exec wrangler deploy --dry-run --config <STAGING_PUBLIC_CONFIG>
pnpm exec wrangler deploy --config <STAGING_PUBLIC_CONFIG>
```

- ステージングでCPU、JWT、外部アクセス経路、DB・Queue動作を確認。連合スイッチは安全性試験後にテストActorのみ有効化。Mastodon/Misskeyへの送信は許可済みテスト相手だけ。テスト用コンテンツを本番に混ぜない。

## 5. 本番デプロイの必須条件

以下の全項目に確認結果を示せる場合に限り、本番へデプロイする。不足を推測で埋めず、デプロイを進められない理由として報告する。連合が未検証でも、所有者の承認があれば連合を無効にした公開ブログのみの構成は別途デプロイできる。この構成ではMVPの連合機能を完了扱いにしない。

- [ ] 所有者指定のCloudflare account/zone/公開ホスト/管理ホスト/usernameを確認済み。DNS競合なし。無料プラン確認済み。
- [ ] 実際に利用可能な管理者ID・Access application・JWT issuer/audience・Allow policy・TLS設定。Access bypass/preview/直接ルートなし。
- [ ] ステージングのCI、CPU PoC、外部相互運用、SSRF/署名/認証/データ漏洩の試験が合格。未解決の重大な脆弱性なし。
- [ ] 本番D1/Queue/DOとステージングが完全に分離。本番鍵が安全に生成・保管・バックアップされ、鍵の再生成がデプロイに含まれない。
- [ ] 既存データがある場合、暗号化したD1 exportを取得・復元試験済み。migrationが後方互換で、失敗時の対策がある。
- [ ] 連合・画像feature flagの初期値と有効化条件、配送予算、Cron、ログが設定済み。意図しない課金リソースがない。

本番では、リソースを確認し、バックアップを取ってからマイグレーションを適用する。公開経路を保護した状態でAdmin/Coreをデプロイし、続いてPublicをデプロイする。DNS、TLS、Accessを確認してスモークテストを実行し、その後に連合を段階的に有効化して所有者に結果を報告する。初回の本番Actor公開前に正規ドメインと鍵を確定する。

### Smoke test

```sh
# BASE_URL は所有者が指定した実URL
curl -fsS "$BASE_URL/"
curl -fsS "$BASE_URL/rss.xml"
# 連合停止時の WebFinger は 404。連合試験では Actor と WebFinger の JSON を確認する
if [ "$FEDERATION_ENABLED" = "true" ]; then
  curl -fsS -G "$BASE_URL/.well-known/webfinger" \
    --data-urlencode "resource=acct:$ACTOR_USERNAME@$PUBLIC_HOST"
  curl -fsS -H 'Accept: application/activity+json' "$BASE_URL/ap/users/$ACTOR_USERNAME"
else
  test "$(curl -sS -o /dev/null -w '%{http_code}' "$BASE_URL/.well-known/webfinger")" = 404
fi
# 管理ホストの HTML・Service Worker・API は、未認証時に Access へのリダイレクトまたは拒否を返す
for path in / /sw.js /api/v1/me; do
  curl -sS -o /dev/null -w '%{http_code}\n' "$ADMIN_ORIGIN$path"
done
```

ActivityPubのスモークテストは連合を有効にしたテスト環境や本番環境で実行し、JSONの正規URLとcontent typeも確認する。認証が必要なスモークテストでは、所有者が許可したログインを使う。投稿と削除の試験は原則としてステージングで行い、本番でのテスト投稿は所有者の合意がある場合に限る。管理画面の操作、RSS、配送状態、ログも確認し、結果を記録する。

## 6. CI/CD

Wrangler 設定を更新したら `pnpm types:public` と `pnpm types:admin` でバインディング型を再生成する。CI は `pnpm types:check` と両 Worker の `deploy --dry-run` を実行する。ローカルの型生成と CI は固定版の Wrangler を使う。

PRでは、lockfileを固定した状態で依存関係をインストールし、lint、typecheck、unit、integration、build、E2Eの順に実行する。依存関係の脆弱性も確認する。GitHub Actionsの権限は原則として `contents: read` とし、外部PRには本番Secretを渡さない。

`main` からステージングへのデプロイは、権限が整えば自動化してよい。本番はGitHub Environmentの承認、または `workflow_dispatch` による明示実行とし、concurrencyで同時デプロイを防ぐ。マイグレーション前にバックアップを取得し、Admin、Publicの順にデプロイしてスモークテストの結果を保存する。初回のデプロイはこの手順書の承認条件に従う。投稿操作では再デプロイしない。

## 7. 運用・復旧

Wrangler 設定のサンプリング初期値は公開 Logs 10%、管理 Logs 100%、両 Worker の Traces 1%。自動の呼び出しログは無効にし、管理 API の想定外の `503` は `X-Request-Id` で構造化ログと照合する。ステージングで CPU 指標、トレースの記録内容、アカウント全体の取り込み量を確認して調整する。

- 日次: Worker req/CPU/1102、DO duration/requests、D1 rows read/written、Queue ops、未配送件数と最古時刻、dead、R2導入後は容量/操作数を確認。アカウント全体の利用量を監視。閾値の目安70%注意/85%高負荷。無料枠で使える通知のみ設定し、有料監視は承認制。
- 週次または変更前: D1をexport（`pnpm exec wrangler d1 export <DB_NAME> --remote --output <SAFE_PATH>`、対応可否/引数は公式docsを確認）、暗号化し外部の安全な保存場所へ。コンテンツのJSON/Markdown export、添付バックアップ（導入時）、鍵の別保管。公開gitやCI artifactへ平文で置かない。復元のリハーサルは別DBで行い、連合をOFFにして重複配送を防ぐ。
- CPU超過: SPECのフォールバック順を適用し計測。連合失敗が公開サイト/投稿保存に波及しないこと。負荷が解消するまで配送を停止できる運用フラグを用意する。停止時はinboxで成功を装わず再試行可能なエラー、outbox/jobは保全。
- キュー障害: D1で `pending` のジョブとリースの失効を確認する。修復後にCronまたは手動で再試行する。Queueのpurgeで復旧を図らない。再送には同じActivity IDを使い、期限、順序、予算を守る。
- 認証障害: 管理APIはアクセスを拒否する。Accessを外して復旧しない。所有者のIdPとAccessの設定を修復し、偽のJWTが拒否されることを確認する。
- 鍵漏洩: 配送停止、アクセス制限、所有者とローテーション/リモート鍵更新計画を実施。鍵・Actor IDを勝手に再生成/変更しない。
- デプロイ障害: 過去のWorker versionへのrollback（Wrangler/Cloudflareの実際の手順を確認）。DB migrationは自動で戻らないため後方互換を維持。破壊的復元は所有者承認、バックアップ、停止中の新規投稿保全が前提。
- 退避/他環境移行: 独自ドメイン、Actor/Object/Activity ID、鍵、D1の投稿・フォロワー・配送履歴を保全。公開AP gatewayの処理先のみ切替可能な設計。旧新両方から配送しない。Cloud Run等の外部環境は承認後に検討。

## 8. Codex最終報告テンプレート

- 実装済み機能 / 未実装機能（MVP/任意）
- 使用言語・依存バージョン・実際のアーキテクチャと設計変更理由
- 実行コマンド・テスト成功/失敗/未実行の内訳
- CPU PoC（Freeの実測、p95/p99、超過、DO/Consumer）、負荷計測条件
- セキュリティ試験、Mastodon/Misskey相互運用の実結果
- デプロイ状況（local/staging/productionを別々に）、URL、commit/version、作成したリソース（Secret値は除く）
- 無料プランの確認結果、想定費用、制限・リスク
- 所有者が必要な設定・許可・作業、復旧手順、バックアップ位置（秘密は除く）

## 参考

- https://developers.cloudflare.com/workers/wrangler/configuration/
- https://developers.cloudflare.com/workers/configuration/routing/custom-domains/
- https://developers.cloudflare.com/workers/configuration/cloudflare-access/
- https://developers.cloudflare.com/d1/wrangler-commands/
- https://developers.cloudflare.com/d1/reference/time-travel/
- https://developers.cloudflare.com/workers/static-assets/binding/
