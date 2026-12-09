# Personal Journal — 実装仕様書

- バージョン: 1.0 / 2026-12-03
- 対象: Codexによる新規実装・テスト・Cloudflareデプロイ
- 目的: 自分のドメインでブログと短文を管理し、ActivityPub対応サーバーへ発信する。通常のブラウザやRSSでも読める。
- 設計状態: 提案仕様。実機でのCPU性能、依存関係の互換性、外部サーバーとの連合はPhase 0で確認する。いずれも未検証。

## 1. スコープと制約

MUST（MVP）: 単一管理者、単一Person Actor、公開投稿、短文・Markdown長文、スマホ対応投稿PWA、下書き保存、編集・削除、一覧・詳細・RSS、投稿ごとの連合選択、Follow/Accept/Undo(Follow)、Create/Update/Delete、配送再試行、バックアップ/エクスポート、認証・監視。

SHOULD（次段階）: 画像4枚まで、ALT、タグ、配信管理・再試行UIの改善、いいね/ブースト/返信受信（公開表示はモデレーション後）。R2は明示承認を得てから有効化する。MVPにR2は不要。

NOT NOW: 他ユーザーをフォローする機能、受信タイムライン、DM、限定公開、複数ユーザー、予約投稿、Mastodon互換クライアントAPI、ネイティブアプリ、動画、独自認証、リンクカードのサーバー取得。ActivityPub C2Sは実装しない。初期段階の連合はS2Sのみ。

無料枠を優先し、ドメインを除く月額0円を目標とする。無料枠の変更、アカウント全体の利用量、外部サービスの課金条件を考慮する。無料枠の超過による停止は許容するが、課金プランを自動で変更してはならない。UIの初期言語は日本語とし、日時はAsia/Tokyoで表示する。DBとAPIではUTCを使う。サイトの名称・言語・タイムゾーンは設定可能とする。

## 2. 技術選定と構成

- TypeScript strict / Node LTS / pnpm workspace / GitHub Actions。
- 公開サイト: Astro + 公式Cloudflare adapter（オンデマンドSSR、静的アセット）。SSRのCPU目標を満たせない場合はHonoによる軽量サーバーHTMLに切り替える。SEO/RSSを犠牲にしたクライアント専用SPAにはしない。
- 管理画面: React + Vite + CSS/Tailwind（必要に応じて）、PWA、IndexedDB。
- API: Hono + Zod。D1 + Drizzle（型付きSQL、マイグレーション。D1固有のbatch等は必要に応じて直接利用）。Markdownはremark/rehype等、安全なHTMLに変換。
- 連合: Fedify（最新の互換性あるセキュリティ修正版）、公式Cloudflareアダプターを確認。暗号処理は標準Web Crypto/Fedify。ActivityPubを自作しない。
- 永続データはD1を基準とし、KVを使う場合はキャッシュに限る。負荷の高い連合処理にはSQLite-backed Durable Objects（DO）を候補とする。Queuesは配送の起動を通知し、Cronは処理されなかった配送を復旧する。R2 Standardは画像機能を使う場合に限る。
- Cloudflare Access（ホスト単位）で管理画面とAPIを保護する。GitHubはソース・CI/CD用で、投稿原本ではない。
- Vitest + Workers互換統合テスト + Playwright。必要に応じてローカルNode/Fedifyテスト環境。

### 2.1 論理構成とデプロイ単位

```mermaid
flowchart TD
  A[スマホ / PC] --> AC[Cloudflare Access]
  AC --> AD[Admin Worker: React assets + Hono API]
  B[ブラウザ / RSS] --> W[Public Worker: Astro SSR / assets]
  F[Fediverse] <-->|ActivityPub| W
  W -->|内部binding| DO[Federation DO / Fedify]
  AD -->|投稿保存| DB[(D1)]
  W -->|公開データのみ| DB
  DO --> DB
  AD --> Q[Queues: job ID]
  C[Cron] --> Q
  Q --> CO[Consumer: dispatch]
  CO --> DO
  DO -->|署名付き配送| F
  AD -.-> R[(R2: optional)]
```

初期は2つの公開Worker（`journal-public`, `journal-admin`）を推奨。Admin側にDOクラス、Queue consumer、Cronを置き、PublicからDOをcross-script bindingで呼ぶ。直接呼び出し時に必要な設定やAstro adapterの制約をPhase 0で確認する。難しい場合は内部専用 `journal-core` Workerを追加しservice bindingで接続（外部公開ルートなし）。Admin/Consumer/CronとDOは内部bindingで接続する。外部公開HTTPで内部ジョブを受けない。Public Workerに管理用秘密鍵を置かない。Public WorkerはD1を読み取り用途のみ使用する（D1 binding自体が読み取り専用という意味ではない）。

DOは原則として状態を保持せず、確定した状態はD1に保存する。外部ネットワークの応答を待つ間に、Actorのすべての処理をロックしない。単一のDOで競合や滞留が起きる場合は、配送先またはジョブ単位の決定的シャーディングを検討する。永続的な順序と冪等性はD1で保証する。DOに独立したフォロワーの記録を設けて基準にはしない。

### 2.2 ドメイン

実際のドメインは所有者が指定する。

- `https://example.com`: 公開サイトとActivityPub。`@me@example.com` を例示値とする。
- `https://write.example.com`: 管理画面と管理API。ホスト全体をAccessで保護。
- `https://media.example.com` は任意。初期は公開側 `/media/:id` でもよい。非公開画像を公開バケットに入れない。
- `BASE_URL` / `ADMIN_ORIGIN` / `ACTOR_USERNAME` を設定で指定。公開URL、Actor ID、Object ID、鍵は本番公開後に変更しない。Host/Forwardedヘッダーから正規URLを無条件生成しない。
- 本番・ステージングは別ホスト、D1、KV、Queues、DO、鍵。テスト用Actorを本番へ流用しない。

### 2.3 リポジトリ構成

次の構成を目安とする。

```text
apps/
  public/            # Astro SSR, AP gateway routes, CSS
  admin/             # React/Vite PWA
  worker-admin/      # Hono API, DO, Queue/Cron
packages/
  domain/            # entity, invariants, types
  application/       # publish/update/delete, follow, delivery
  db/                # D1 repository, migrations
  federation/        # Fedify, actor/object dispatchers, handlers
  markdown/          # safe rendering
  shared/            # DTO, schema, configuration
  adapters/          # D1, queue, key store, optional R2
scripts/             # provision/check/backup/smoke scripts
tests/               # unit/integration/e2e
docs/                # SPEC, DEPLOY, DECISIONS, POC_RESULTS
.github/workflows/   # CI and deploy
```

実行環境への依存はRepository、DeliveryTransport、SigningKeyStore、Clock等の境界に分離する。最初から複数クラウド用実装は不要。Nodeへの移植のためにインターフェースを維持する。

## 3. 画面とユーザー体験

公開サイトは統合タイムライン `/`、長文一覧 `/blog`、記事詳細 `/blog/:slug`、短文一覧 `/notes`、短文詳細 `/notes/:id`、`/tags/:tag`、`/about` を提供する。RSSは全件、長文、短文をそれぞれ配信する。一覧は1ページ20件とし、`published_at` と `id` を使った安定したカーソルページングを採用する。HTMLにはOGP、canonical、RSS discoveryを設定し、必要に応じてActivityPub alternative linkを加える。削除済みの投稿には404または410を返す。slugの変更は原則禁止し、将来リダイレクトで対応する。

管理: 起動後すぐ短文入力、記事モード切替、下書き一覧、投稿済み一覧、編集/削除、連合ON/OFF、配送状態、エクスポート。短文は500 Unicodeコードポイント（入力とAPIで同じ数え方）、空白だけ不可。長文はタイトル必須、Markdown本文、要約（任意）、slugの自動生成/重複確認、タグ、プレビュー。本文上限64KiB UTF-8、タイトル120コードポイント、要約250コードポイント、タグ最大10個（各50コードポイント）を初期設定にする。公開時に確定するslugを永続化する。短文はプレーンテキスト、URL/改行を安全にHTML化。Markdownの生HTMLは無効、出力をサニタイズ。重い変換はDO候補に移す。ブラウザ生成HTMLを無条件で信頼しない。

PWA: manifest (standalone, icons 192/512)、Service Worker、iOS/Androidのホーム画面追加案内。管理アプリはアプリシェルだけをキャッシュ可能（認証画面・API・下書きレスポンスをキャッシュしない）。IndexedDBに編集中の原文、idempotency key、更新時刻を保持。オフライン時は保存してオンライン時に手動再送できること。明示的にログアウト/下書き消去、投稿成功後に該当ローカル下書きを消す。端末に下書きが残る旨を表示。Service Workerのscopeを管理ホスト内に限定。自動投稿やBackground Syncに依存しない。タップ領域44px目安、片手操作、キーボード表示時の送信ボタン、送信中の多重タップ防止、エラー時の原文保持をテスト。

別タブの更新と競合した端末下書きは、再送情報とともに復元一覧に残す。端末に保存できない場合は、画面内の原文を保持し、明示的に選択した場合にオンライン送信できる。その場合の再送情報は、同じ画面を開いている間に限り利用できる。オフライン用アプリシェルはビルド単位で更新し、新しい版の資産が揃うまで直前の正常な版を使う。入力エラーは項目の近くに表示し、送信時は最初の該当項目にフォーカスを移す。

## 4. データモデル

データベースはSQLite/D1を使い、時刻はUTCのUnix時刻をミリ秒で記録する。IDは検証済みのライブラリで生成するUUIDv7、または安定したUUIDを使う。外部URIとローカルIDは別々に管理し、外部URIの大文字小文字や末尾スラッシュを安易に正規化しない。マイグレーションの適用順序を管理し、外部キー、CHECK制約、UNIQUE制約、クエリ用のインデックスを設定する。

| テーブル | 必須列・制約 |
|---|---|
| posts | id PK, type(note/article), status(draft/published/deleted), slug UNIQUE nullable, title, body, body_html, summary, federate bool, version int, created_at, updated_at, published_at, deleted_at |
| post_revisions | post_id FK, version, title/body/summary/body_html, created_at, PK(post_id,version); 公開後編集履歴は管理専用 |
| tags / post_tags | tag id/name UNIQUE, post_id FK, tag_id FK, PK(post_id,tag_id) |
| followers | actor_uri PK, inbox_uri, shared_inbox_uri nullable, follow_activity_id UNIQUE, state(active/removed), created_at, updated_at |
| inbox_events | activity_uri PK, actor_uri, type, received_at, processed_at/status; 検証後のみ記録、重複処理防止 |
| activities | id PK, post_id nullable FK, type, actor_uri, object_uri, payload_json, post_version nullable, created_at; 同一イベントのIDと内容は安定 |
| outbox_events | id PK, activity_id UNIQUE FK, status(pending/expanding/expanded), cursor, lease_until, attempt_count, next_attempt_at, created_at |
| delivery_jobs | id PK, activity_id FK, inbox_uri, status(pending/inflight/succeeded/retry/dead/cancelled), attempts, lease_token, lease_until, next_retry_at, last_error, created_at, updated_at, UNIQUE(activity_id,inbox_uri) |
| delivery_audience | post_id, actor_uri, inbox_uri, first_activity_id; 送信を試みた配信先の記録。更新削除時に利用 |
| idempotency_keys | key PK, request_hash, result_id, response_code, created_at; 同じキー/異なる本文は409 |
| attachments (optional) | id PK, post_id nullable, object_key UNIQUE, status(staged/public/deleted), mime_type, byte_size, width, height, alt_text, created_at |

インデックス: posts(status,published_at DESC,id DESC), posts(type,status,published_at DESC,id DESC), delivery_jobs(status,next_retry_at,id), outbox_events(status,next_attempt_at,id), followers(state,actor_uri), tags join。不要な全表走査を避け、EXPLAIN QUERY PLANとD1 rows_read/rows_writtenを確認する。

### 4.1 状態と削除

`draft → published → deleted`。公開後の編集はversionを増やし、公開時刻を変えない。公開から下書きへの遷移、公開後の連合設定変更（初期は固定）は禁止。連合済み投稿の削除では同一Object IDのTombstoneとDeleteを生成し、少なくとも過去に配送を試みた宛先へ通知する。外部コピーの完全消去は保証しない。

削除済みの投稿は公開HTML、RSS、outboxコレクションから除外する。公開APIから過去のCreate/Updateを取得できないようにする。本文、履歴、添付は削除するか、明示した短い保管期間内に消去する。配送に必要な最小限のメタデータとTombstoneだけを残す。未配送のCreate/Updateは取り消し、`inflight` の配送と競合する場合は後からDeleteを配送する。削除前に取得されたリモートコピーやバックアップは別に扱う。未公開の下書きを削除しても外部には通知しない。

## 5. HTTP API仕様

管理API `/api/v1` はwriteホストでのみ提供し、認証を必須とする。応答はJSONで返し、`Cache-Control: no-store` を指定する。エラー時は `{ "error": {"code":"...", "message":"..."} }` を返す。秘密情報やスタックは返さない。

| Method / path | 用途 |
|---|---|
| GET /me | 管理者確認 |
| GET /posts?type=&status=&cursor= | 管理一覧 |
| POST /posts | 下書き作成または即時公開 |
| GET /posts/:id | 下書き含む詳細 |
| PATCH /posts/:id | 編集、expectedVersion必須 |
| POST /posts/:id/publish | 下書き公開、expectedVersion必須 |
| DELETE /posts/:id | 削除、expectedVersion必須 |
| GET /followers | フォロワー一覧 |
| GET /deliveries?status=&cursor= | 配信状態 |
| POST /deliveries/:id/retry | dead/retryを安全に再登録 |
| GET /export | 24件までのバージョン付きJSON/Markdownエクスポート。25件以上は422 |
| GET /export/page?cursor= | 管理画面用のページ取得。`{ "version": 1, "posts": [...], "cursor": "..." }` を返す |
| POST /media / DELETE /media/:id | オプション、画像 |

エクスポートは下書きと公開済み投稿を含み、削除済み投稿を除く。`/export/page` は投稿ID順で最大5件を返す。最初の要求では `cursor` を省略し、以降は応答の `cursor` をそのまま渡す。`cursor: null` で完了。取得途中で投稿が変更された場合は409を返す。管理画面は全ページ取得後にファイルの保存を案内する。

次はPOSTリクエストの例。リクエストヘッダー `Idempotency-Key` にはUUIDを必須とし、公開などの書き込み操作にも適用する。

```json
{"type":"note","body":"今日は散歩しました。","status":"published","federate":true,"tags":["日記"]}
```

成功時の `201` 応答例を示す。

```json
{"id":"<uuid>","status":"published","version":1,"url":"https://example.com/notes/<uuid>","federationStatus":"pending"}
```

422 入力不正、401 未認証、403 権限/Origin不正、404 不存在、409 バージョン競合/冪等キー不一致、429 制限、503 一時障害。PATCH/DELETE/公開の書き込み時はversion比較をSQL条件として原子的に処理する。冪等キーの記録も同じ確定トランザクションに含める。D1 batchはトランザクションだが、UPDATEの0件は例外にならないため条件付きINSERT・SQL制約等で競合時に副作用を作らない設計をテストする。DB確定前に成功応答を返さない。配送完了を待たず、保存成功と配送状態を別に表示する。

## 6. ActivityPub / Fedify

### 6.1 公開エンドポイント

- `GET /.well-known/webfinger?resource=acct:me@example.com`: 正規Actorに対するJRD。未知のresourceは404。`rel=self`、`type=application/activity+json`、`href`を含む。
- `GET /ap/users/me`: Person Actor、name、preferredUsername、summary、url、inbox、outbox、followers、following、publicKey、必要なcontext。`manuallyApprovesFollowers=false`。公開鍵IDは安定。
- `POST /ap/users/me/inbox`: 署名付きActivity受信。Fedifyに原本のURL/本文/ヘッダーを渡し、内部ホスト名で署名対象を置換しない。未知/不正Activityに適切な応答。受信上限256KiB（streamでも強制）、署名検証・外部取得にも上限。
- `GET /ap/users/me/outbox`, `/followers`, `/following`: OrderedCollection等。ページング、フォロワーの個別URIは公開しない方針（件数のみを返す形式の相互運用性を確認）。followingは空。outboxは連合公開済みCreateのみのページを基本にする。
- `GET /ap/objects/:id`, `/ap/activities/:id`: 公開済み・連合対象のみ公開。下書き、ローカルのみ、削除前の本文を漏らさない。削除オブジェクトはTombstone/410（相互運用を確認）。
- NodeInfo、共有inboxの公開は必要性を確認して追加。送信側のsharedInbox集約はMVP。

ActivityPub JSONは `application/activity+json` または適切なJSON-LD profile、WebFingerは `application/jrd+json`。HTML/APIのURLを分離し、必要なら公開HTMLにalternate linkを設定。APエンドポイントにAccessやブラウザチャレンジを適用しない。

### 6.2 Actorと投稿表現

Actor ID = `${BASE_URL}/ap/users/${ACTOR_USERNAME}`、Object ID = `${BASE_URL}/ap/objects/${postId}`、Activity ID = `${BASE_URL}/ap/activities/${activityId}`。Object IDはCreate/Update/Deleteで不変。Activity IDはイベントごとに新規、再試行は同一。公開鍵は初回生成したRSA鍵（Fedify推奨互換方式）をSecretsに保存。公開鍵/秘密鍵をデプロイごとに再生成しない。鍵ローテーションは別途運用計画を作る。秘密鍵を公開側Worker・DBエクスポート・ログに入れない。

短文はNote本文、長文はタイトル＋要約＋正規URLをNoteとして配送。長文内部型articleとAP型Noteは区別。要約省略時は安全に抽出したプレーンテキストから生成、全体は互換性を考え500文字相当に収める（リンクの文字数を含む実装方針を文書化）。両方を二重投稿しない。公開宛先 `to: [https://www.w3.org/ns/activitystreams#Public]`, `cc: [actorFollowersUrl]` をNoteとActivityで整合させ、実際の配送先はフォロワーInboxのみ（Public URIにPOSTしない）。`attributedTo`, `published`, `updated`, `url`, `content`（安全なHTML）, `tag`を適切に設定。ハッシュタグはHashtagオブジェクトとサイト内タグリンク。任意画像はImage添付とALT。

```json
{
  "@context":"https://www.w3.org/ns/activitystreams",
  "id":"https://example.com/ap/activities/<activity-id>",
  "type":"Create",
  "actor":"https://example.com/ap/users/me",
  "to":["https://www.w3.org/ns/activitystreams#Public"],
  "cc":["https://example.com/ap/users/me/followers"],
  "object":{
    "id":"https://example.com/ap/objects/<post-id>","type":"Note",
    "attributedTo":"https://example.com/ap/users/me",
    "content":"<p>今日は散歩しました。</p>",
    "published":"2026-12-03T00:00:00Z",
    "url":"https://example.com/notes/<post-id>",
    "to":["https://www.w3.org/ns/activitystreams#Public"],
    "cc":["https://example.com/ap/users/me/followers"]
  }
}
```

JSONは概念例。実装はFedify vocabulary/APIを使う。署名形式は対象サーバーが対応する従来HTTP Signaturesを基本とし、RFC 9421等はFedifyの互換機能を確認。鍵の所有者・Activity actor・対象の関係を検証。鍵取得や署名検証をスキップしない。

### 6.3 受信処理

Followを受け取ったら、対象がローカルActorであり、署名とActorが正当であることを検証する。フォロワー登録とAcceptの配送イベントは同じD1トランザクションで記録する。Acceptは元のFollowを参照し、署名して個別Inboxに送信する。同じFollowを再受信しても重複登録しない。再フォローの場合は新しいFollow IDに更新する。

Undo(Follow)では、同じActorからのUndoが現行のFollowを対象にするときに限って解除する。古いUndoでは新しいFollowを解除しない。未対応のLikeやCreateなどは副作用を起こさない。Actor情報は安全なFedify loaderで解決する。Inboxは検証と永続化が済んだ後か、検証済みイベントを耐久的に保管した後に成功応答を返す。未検証のリクエストを安易にqueueへ投入しない。

### 6.4 Transactional outbox / 配送

1. 投稿の公開・更新・削除とactivities/outbox_events/idempotencyの確定を同一D1 transactionで行う。ローカルのみの場合は連合イベントなし。
2. DB確定後にQueueへイベントIDを送る。送れなくても公開成功は保持、Cron（例15分）で未展開outbox/未配送jobを再検出する。`waitUntil` は補助であり永続性の根拠にしない。
3. Outbox展開はカーソルで小分け（例20件）にし、フォロワーのsharedInboxを優先して同一URIを集約。D1に配送jobをUNIQUEでupsert。元投稿の配信対象を記録。Update/Deleteは元の配送先（解除済みを含む必要な宛先）も対象にし、不要な新規Createを行わない。Follow解除後は新規投稿を送らない。
4. Queueのメッセージは `{"kind":"expand"|"deliver","id":"..."}` など小さいID中心。Consumerはclaim（期限付きlease、条件付き更新、lease_token）してから処理。1ジョブ1Inbox、batch初期1。DOへ転送し、重い署名処理をHTTP/Cron Workerから分離。ジョブが完了済みならack。処理中クラッシュ時はlease失効後に回収。
5. 同じ投稿・InboxへのCreate→Update→Deleteの順序をD1条件で担保（FIFO Queueを仮定しない）。古い更新の抑止、削除時の競合をテスト。失敗後の再送は同一Activity ID。外部POST後DB更新前のクラッシュで再配送されうるため、exactly-onceとは主張しない。
6. HTTP 2xxを配送成功（相手での表示完了ではない）とする。429/5xx/timeoutは指数バックオフ＋jitter（例1m,5m,30m,2h,12h,24h,48h; Retry-Afterを上限付き尊重）。404/410は恒久失敗候補として配送先を無効化/再解決、その他4xxは分類し無限再試行しない。401/403は署名や鍵の調査対象。最大7回または7日でdead、管理画面に表示し手動再試行可。
7. Queueの24時間の保持期間に依存せず、次回の試行時刻をD1に保存する。再試行はD1の記録を基準とし、DLQは必要な場合に補助として使う。キューのack/retryとD1のスケジュールがそれぞれ無限に再試行するのを防ぐため、原則としてD1で再試行し、DB障害などの場合だけqueue retryを使う。

Fedifyの公式Queue統合と独自D1 outboxの整合をPoCで確認。Fedifyの配送APIが実際のHTTP結果を返す同期モード、または成功/失敗を観測できる公式コールバックを使う。Fedify内部queueに投入できただけでjobをsucceededにしない。独自の配送実装を増やさず、公式APIで実配送結果を確実に追跡できる方式を採用し、選択をDECISIONS.mdに記録。KVの結果整合性を冪等性ロックの根拠にしない。

## 7. セキュリティ

- 管理ホストはAccessのAllow policyを所有者の1アドレス/IDに限定、必要に応じIdP側MFA。APIはJWT署名（信頼したJWKS/issuer/audience/期限/メールまたはsub）を検証、単なるヘッダーの存在を信頼しない。JWKS取得失敗時もfail closed。管理Workerのworkers.dev/preview/不要ルートを無効化。公開Workerに管理パスを露出させない。
- 書き込みは同一Originの厳密な照合、CSRF対策、JSON content type、CORSは原則なし。Accessを迂回した直接リクエスト、偽JWT、期限切れ、別audをテスト。管理API、下書き、エクスポートはno-store。
- Prepared statements、入力上限、HTMLサニタイズ、CSP、X-Content-Type-Options、Referrer-Policy、frame-ancestors、必要なHSTS。Markdown生HTML禁止、URLプロトコル制限、タグ/タイトルをescape。RSS XMLもescape。
- Fedifyのセキュリティ修正版、署名/所有者/リプレイ検証、Activity ID重複防止、外部リクエストの期限/サイズ/リダイレクト回数上限、レート制限、ドメインブロックリスト。外部URLのSSRF対策（HTTPSのみ、private/loopback/link-local等、IPv4/IPv6、DNS rebinding、redirectを含む）。Workers環境で公式loaderの保証範囲を調査し、DNS検証後に別解決するだけでは不十分と認識する。安全性を証明できなければ外部連合を無効化し、修正済みNodeランタイム等へ移行するまで本番を公開しない。ユーザー指定URLへの任意fetch・リンクカード取得を行わない。
- APに対するBot challengeを避けるが、必要なパスだけ例外化する。全サイトのWAF/セキュリティを解除しない。無料で使用可能なレート制限機能またはアプリ側の有界ガードで負荷を抑える。
- エラー/ログに本文、アクセストークン、秘密鍵、完全な署名ヘッダー、未公開情報を出さない。外部由来の文字列をログに無制限出力しない。

## 8. CPU時間と無料枠の検証

2026-12-03に確認した公式資料の目安: HTTP/Cron Worker FreeはCPU 10ms、100,000 req/day、50 subrequests/request。DOの一般制限表は30秒の既定CPU上限を記載、SQLite-backedはFree対応。ただし一般Workers制限への参照もあるため、DOのFreeでの実挙動は実測を必須とする。Queue consumerもwall timeとCPUを混同しない。D1は5M rows read/day・100k rows written/day・総5GB（インデックス更新も消費）、KVは100k reads/day・1k writes/day、Queues 10k ops/day・24h保持、DO 100k req/day・13k GB-s/day（稼働時間の別制限）。R2はStandard 10GB-monthなど無料枠後の課金あり。実際のプランと最新公式値は実装時再確認。

Phase 0で専用テストWorker/DO/Queueを作成（許可済み無料アカウントのみ）。実ランタイムのCPU統計とwall timeを分けて測る。ローカルの経過時間だけをCPU時間と称しない。Cloudflare observability/logsでoutcome、CPU、wall、DO例外、Queue再試行、D1 rowsを記録。計測時はテスト用鍵・Actor、許可されたテスト宛先を利用。各正常ケース100回を目安（外部サーバーに負荷をかけずfixture/mock相手を使う）、cold/warm、KV hit/miss、エラー、最大許容本文を含める。p50/p95/p99、最大、超過数、実行環境、バージョン、日時、サンプル数を `docs/POC_RESULTS.md` に記録。

| 処理 | 初期実行先 | 合格目標 |
|---|---|---|
| WebFinger/Actor/Note取得 | Public Worker/必要時DO | HTTP p95<=5ms, p99<=8ms |
| 短文投稿・認証・DB保存 | Admin Worker | HTTP p95<=7ms, p99<=9ms |
| タイムライン/長文/RSS | Astro Worker | HTTP p95<=7ms, p99<=9ms |
| Follow受信・署名・JSON-LD | DO | HTTP gatewayは上記目標、DOは実測上限の十分内側（目標p95<=250ms） |
| 署名付きAccept/Create配送 | DO / Consumer | dispatchは軽量、DO/Consumerは実測上限内 |
| Outbox展開/Cron | Worker / DO | HTTP/Cron p95<=7ms、サイズを分割 |

表の数値は設計目標であり、実測結果を保証しない。CPU超過（1102/exceededCpu）や未処理の例外が再現する場合は不合格とする。正常系で頻繁なCPU超過は許容しない。DOが期待どおり動作するか、Freeで必要な処理時間が得られるかを確認する。Fedifyとnodejs_compat、crypto、JSON-LD loader、署名、外部配送、クロスWorker bindingも確認する。

対策順序: (1) HTML/JSON生成の事前処理、軽量クエリ・サイズ制限・キャッシュ、認証ライブラリの最適化。(2) 重処理をDOへ移す。Queue/Cronはdispatchのみ。(3) Astro SSRが重ければHono SSR、必要ならDOでレンダリングして公開キャッシュ。(4) DOがFreeで不合格なら、Worker無料枠で安全な処理範囲だけ実装・連合機能は無効、または所有者にWorkers Paid（月$5〜、要承認）/Cloud Run等の選択肢を提示。自動課金/外部契約は禁止。公開URL/Actor ID/鍵/D1データを維持できる移行計画を残す。`waitUntil`、単純な非同期化、WASMだけでCPU上限が増えるとは考えない。

### 8.1 キャッシュ・負荷予算

- 静的資産はStatic Assetsへ。Workerを通さない静的配信とSSR/cache hitを区別。公開HTML/RSS/AP GETのみ短TTL（初期30〜60秒）を検討。公開キャッシュキーは正規ホスト・パス・必要なquery・表現を区別、任意クエリの増殖を防ぐ。認証付きレスポンス、404下書き等を公開キャッシュに混ぜない。編集削除時の無効化（Cache APIの地域性を考慮）と最大stalenessを明示。削除済み情報はTTL後に必ず消え、緊急purge手順も用意。
- 投稿20件/日、実効Inbox 50、受信1,000件/日、動的PV90,000/日はストレス想定（ユーザーの確定要件ではない）。90,000PVだけで100,000 HTTP枠の90%を使用し、他APIやボット等に余裕が少ない。1日1,000配送を3操作とすると3,000 Queue ops、別途展開・再試行等を加算。通常の運用目標は枠の70〜80%未満。静的化/キャッシュ、負荷制限、ページサイズを優先し、PVを保証しない。
- UTC日単位の自アプリ配送試行予算（初期2,000件/日、設定可）をD1原子的カウンター等で管理し、超過時は未配送のまま次日に繰越。これはアカウント全体の課金制御ではない。実測Queue ops/DO duration/DB rowsを監視し必要に応じ予算を下げる。DB/Queue上限時は無限ループせず503/バックオフ。管理者に未配送数、最古ジョブ、dead件数を表示。

## 9. 画像

R2の利用が承認されてから画像機能を追加する。

JPEG/PNG/WebP、1投稿4枚、1枚2MiB以下、最大長辺1600px、目標300KiB。ブラウザでdecode/re-encodeしEXIF/GPSを除く（iOS HEICなど未対応形式のエラー表示）。サーバーで容量、magic bytes、MIME、寸法等を確認しSVG/HTML等は拒否。非公開ステージングバケット/領域と公開配信を分離、公開APIはD1の公開状態を確認。公開時のDB/R2整合・孤立ファイル削除・失敗時再試行を設計。安易にpublic bucketを使わない。R2公開は明示承認、初期8GBのアプリ内容量上限、操作回数監視。上限は課金額の保証ではない。画像機能が無効でもテキスト投稿は完全動作すること。

## 10. 実装フェーズと受け入れ基準

Phase 0ではPoCを行い、結果、採用した構成、フォールバックを `docs/POC_RESULTS.md` に記録する。認証や連合の安全性に未解決事項があれば、本番デプロイには進まない。

Phase 1: D1 migration、投稿CRUD、公開HTML/RSS、認証、React PWA。以下を満たす。
- [ ] 375px幅の画面で短文を入力、下書き保持、投稿、編集、削除できる。500文字境界、ネット切断、再送時の多重投稿なし。
- [ ] 長文Markdown作成/プレビュー、記事・短文の混在タイムライン、タグ、ページング、RSSが機能。
- [ ] 同じ冪等キー+同じ要求は同じ結果、異なる要求は409。並行編集で片方は競合、連合イベントも余計に発生しない。
- [ ] 下書きやローカルのみ投稿がAP/RSS等に意図せず露出しない（ローカル公開投稿は通常RSSに掲載）。XSS/CSRF/認証バイパス試験に合格。

Phase 2: Fedify、連合・Transactional Outbox。
- [ ] WebFinger/Actorの正しいJSONとcontent type、未知resource 404。Mastodon/Misskeyのテスト環境から検索・フォロー・解除できる。
- [ ] 正当FollowにAccept、重複Follow/Undo/署名不正/Actor不一致を処理。古いUndoが現行Followに影響しない。
- [ ] 短文と長文要約が同一Actorで表示され、Create/Update/Deleteが正しいObject IDを維持。連合OFFは外部送信なし。
- [ ] sharedInboxは1宛先に集約。Queue登録失敗、重複配送、timeout/429/500、24h超の停止、lease失効、Create/Update/Delete順序、削除競合でジョブを失わない。
- [ ] 未認証・悪意あるURI/redirect/署名・過大payloadを拒否。DB確定前に配信しない。

Phase 3: 運用・完成。
- [ ] ホーム画面追加、オフライン下書き、管理配送画面、再試行、JSON/Markdown export、復元手順。iOS/Android実機がない場合はブラウザ模擬結果と未検証を明記。
- [ ] lint/typecheck/unit/integration/build/E2EをCIで実行。主要SQLとCPU計測、監視・バックアップの実施結果を文書化。
- [ ] DEPLOY.mdの本番条件を満たし、所有者指定の実ドメインでsmoke test。外部相互運用に使うアカウント/サーバーが未提供なら未検証のままとし、成功を装わない。

Phase 4（任意）: R2画像、受信リアクション/返信、その他拡張。MVPを遅らせない。

## 11. 参照資料

2026-12-03に確認した。実装時に再確認する。

- Cloudflare Workers limits: https://developers.cloudflare.com/workers/platform/limits/
- DO limits/pricing: https://developers.cloudflare.com/durable-objects/platform/limits/ / https://developers.cloudflare.com/durable-objects/platform/pricing/
- Queues limits/pricing: https://developers.cloudflare.com/queues/platform/limits/ / https://developers.cloudflare.com/queues/platform/pricing/
- D1 pricing/batch: https://developers.cloudflare.com/d1/platform/pricing/ / https://developers.cloudflare.com/d1/worker-api/d1-database/
- KV limits: https://developers.cloudflare.com/kv/platform/limits/ / https://developers.cloudflare.com/kv/platform/pricing/
- Static Assets: https://developers.cloudflare.com/workers/static-assets/binding/
- Access JWT: https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
- R2 pricing: https://developers.cloudflare.com/r2/pricing/
- Fedify deployment/security: https://fedify.dev/manual/deploy / https://fedify.dev/manual/federation / https://fedify.dev/manual/inbox / https://fedify.dev/changelog
- Astro Cloudflare adapter: https://docs.astro.build/en/guides/integrations-guide/cloudflare/
- ActivityPub: https://www.w3.org/TR/activitypub/ / https://www.w3.org/TR/activitystreams-core/ / https://docs.joinmastodon.org/spec/activitypub/
