# Phase 0 技術検証結果

## ローカル実行

2026-12-03 JSTにローカルで実行した。実行環境は Windows、Node.js 24.23.0、pnpm 10.32.1、Wrangler 4.170.0、Astro 7.4.14、Cloudflare adapter 14.4.10、Fedify 2.4.6。Wrangler のテストハーネスから workerd、SQLite-backed Durable Object、ローカル D1、Queues を使った。Cloudflare アカウントは使っていない。

| 処理 | 条件 | N | p50 | p95 | p99 | 最大 | 判定 |
|---|---|---:|---:|---:|---:|---:|---:|
| Queue 登録 + DO の Note JSON-LD 変換 | ローカル経過時間、直列 | 100 | 11.35 ms | 14.49 ms | 16.12 ms | 16.19 ms | 疎通合格 |
| Workers Free HTTP / Cron / DO / Consumer | Cloudflare 実 CPU | 0 | — | — | — | — | 未測定 |

Node.js の高分解能タイマーで、ローカルのリクエスト開始から JSON の読み取り完了までの経過時間を測定した。最初のリクエストは 16.19 ms で、測定前に同じ DO が起動済みだった。Consumer による D1 への書き込みは別途確認した。Cloudflare での実 CPU 時間と 1102 の発生件数は未測定。

## 機能・安全性

- WebFinger、Actor、未知のアカウントへの 404 をローカル HTTP 経路で確認した。
- ローカルプロキシが Host ヘッダーを書き換える環境だったため、署名対象を保持してテスト専用の DO RPC に渡した。Fedify で Follow、重複、Undo、古い Undo、未署名を検証した。過大 Inbox ボディは HTTP 経路で 413 になった。
- Cron が未配送を検出し、Queues と DO を経由してテスト相手の署名検証に渡す経路で Accept の成功を確認した。相手は同じローカル試験内の検証関数。外部 HTTP 送信、Mastodon、Misskey、実ゲートウェイでの署名透過は未検証。
- ローカル D1 統合で冪等保存、同時更新、shared inbox の集約、429、lease 失効、Delete 順序、本文消去を検証した。公開タイムラインの SQL が `posts_timeline` を利用することを EXPLAIN QUERY PLAN で確認した。
- JWT 試験はテスト署名鍵で実施した。Cloudflare Access の本物の issuer/JWKS、IdP、DNS/TLS、ドメイン全体のアクセス保護は未検証。
- データのない開発用 D1 に二件のマイグレーションを適用し、SQL をエクスポートして独立した一時ストレージに復元した。テーブル16件を確認した。実データのバックアップと復元は未実施。

## 判定

投稿と公開サイトのローカル検証は継続できる。外部接続先の固定・リダイレクト時の安全性、Free の実 CPU・D1 行数、実 Access と許可済み相手との相互運用を確認するまで、外部連合と本番公開は停止する。Free の負荷試験では HTTP/Cron/DO/Consumer の実 CPU と経過時間を別に集計し、状態コード、超過件数、D1 利用量を記録する。

[Workers の制限](https://developers.cloudflare.com/workers/platform/limits/) / [Durable Objects の制限](https://developers.cloudflare.com/durable-objects/platform/limits/) / [Fedify のデプロイ資料](https://fedify.dev/manual/deploy)

## 実インスタンスのローカル連合試験

2026-12-04 JSTに、Windows 上の Ubuntu WSL 2、Docker Engine 29.9.3、Compose 5.7.0 で Mastodon 5.0.0 と Misskey 2026.11.1 を起動した。HTTPS には試験専用 CA を使った。全アプリと検証コンテナを、ポートを公開しない内部ネットワークに配置した。検証コンテナにデフォルトの IPv4 経路がないことと、三つの試験ホストが内部ゲートウェイだけを指すことを確かめた。

| 経路 | 確認内容 | 結果 |
|---|---|---|
| Mastodon → Misskey | アカウント解決、Follow/Accept、署名付き Create の相手側保存、Undo の反映 | 合格 |
| Misskey → Mastodon | アカウント解決、Follow/Accept、署名付き Create の相手側保存、Undo の反映 | 合格 |
| Personal Journal ↔ Mastodon | WebFinger/Actor 解決、受信 Follow、送信 Accept と Create の Mastodon 側保存、受信 Undo の D1 反映 | 修正後合格 |
| Personal Journal ↔ Misskey | WebFinger/Actor 解決、受信 Follow、送信 Accept と Create の Misskey 側保存、受信 Undo の D1 反映 | 合格 |

同じテスト用アカウントで再試験した際は、Misskey → Mastodon の再フォローが制限時間内に成立しなかった。初回は双方向で成功した。

Mastodon の署名付き Actor 取得をローカルの実通信で検証した。Mastodon の Undo は実際にフラグメント付き ID を生成するため、Journal では Activity ID と Inbox URL の入力検証を分けた。修正後の `bash start.sh --journal-only` は終了コード 0。フラグメント付き Undo を加えた既存の `pnpm test:poc` も通過した。

初回起動時に Caddy の ACME 用 DNS 照会が内部ネットワークで拒否されるログがあった。Caddy の自動証明書取得を無効にし、三ホストを含むローカル証明書を使うよう修正した。Cloudflare の実 CPU、公開ゲートウェイ、インターネット上の相互運用はこの試験の対象外。

[ローカル実インスタンス連合試験の再現手順](../tests/federation-local/README.md)

## ローカル運用の再検証

2026-12-08 JSTに再検証した。

- Windows、Node.js 26.14.0、pnpm 10.32.1、Wrangler 4.170.0。生成バインディング型の検査、lint、型チェック、単体5件、D1統合5件、Chromium E2E 6件、公開・管理 Worker の dry-run が通過した。管理一覧の既定クエリが `posts_admin_list` を使うことを確認した。
- ローカル D1 の 64 KiB の記事を SQL から直接取り込むと、`SQLITE_TOOBIG` が発生した。長い SQL 文を分割して新しいローカル D1 に取り込み、絵文字・引用符・改行を含む本文と生成 HTML、改訂履歴、下書き、タグ、配送先に対応する Activity ID、外部キーを照合した。
- Phase 0 と同じローカル PoC を100回実行した。経過時間は p50 11.71 ms、p95 17.24 ms、p99 19.17 ms、最大22.52 ms。Cloudflare の実 CPU、アカウント利用量、実 Access、リモート復元は未測定・未検証。

## 配送の復旧と依存関係の再検証

2026-12-09 JSTに再検証した。

- ローカル D1 で、順番待ちのジョブが回収枠を占めないこと、日次予算の翌 UTC 日への繰り越し、期限切れリースの終了、HTTP 500 とタイムアウト後の同一 Activity ID での再送を確認した。統合テスト6件が通過した。
- `pnpm audit --audit-level high` で既知の脆弱性は0件。ローカル PoC 100回の経過時間は p50 9.99 ms、p95 14.59 ms、p99 18.12 ms、最大21.54 ms。Cloudflare の実 CPU と外部配送は未測定・未検証。

## 公開ステージングの CPU 検証

2026-12-10 JST。公開 Worker の旧版と、投稿入力スキーマを依存から外した版を同じステージングで比較した。版指定の GET をタイムライン、RSS、存在しない記事、概要に各12回ずつ送り、同じ経路の応答本文と HTTP ステータスの一致を確認した。観測された試験リクエストの拠点は NRT。ステージングの記事は0件だったため、64 KiB の Markdown 記事を使ったタイムライン、記事詳細、RSS の応答はローカル D1 と workerd で確認した。

| Cloudflare Analytics の集計 | 件数 | CPU p50 | CPU p95 | CPU p99 | 起動 CPU p99 | 実行エラー |
|---|---:|---:|---:|---:|---:|---:|
| 比較前の旧版（直近24時間の範囲） | 116 | 3.18 ms | 56.08 ms | 61.02 ms | 48.29 ms | 0 |
| 比較時の旧版（同一5分間） | 47 | 1.67 ms | 3.35 ms | 75.46 ms | 70.39 ms | 0 |
| 比較時の軽量化版（同一5分間） | 48 | 2.26 ms | 4.23 ms | 25.07 ms | 25.82 ms | 0 |

比較のパーセンタイルは少数の起動サンプルに左右される。起動 CPU は起動報告のない呼び出しを0として集計されるため、二つのパーセンタイルの差から処理時間は算出できない。ソースマップと Wrangler の作業ファイルを除いた公開 JavaScript は 802,441 バイトから 633,315 バイトへ約21%減った。軽量化版の p95 は 7 ms 以内、p99 は 9 ms の目標を超えた。実データ相当の記事を含む複数拠点での CPU 検証は継続する。

[Workers の CPU 上限](https://developers.cloudflare.com/workers/platform/limits/#cpu-time) / [Workers Analytics](https://developers.cloudflare.com/workers/observability/metrics-and-analytics/)

## Hono SSR のステージング比較

2026-12-12 JST。通常配信を従来版の100%に保ち、Cloudflare のバージョン指定で試験版にアクセスした。通常のステージング D1 と分けた性能試験用 D1 に、本文64 KiBの記事4件、短文20件、公開されない下書き1件を登録した。成田とアトランタから、タイムライン、記事詳細、タグ、総合 RSS、記事 RSS を各9回取得した。レスポンス、CSP、`no-store`、下書きが応答に含まれないことを確認した。

| 公開 Worker | 拠点 | 件数 | CPU p50 | CPU p95 | CPU p99 | 起動 CPU p99 | 実行エラー |
|---|---|---:|---:|---:|---:|---:|---:|
| Astro | 成田 | 45 | 2.96 ms | 5.92 ms | 18.74 ms | 20.70 ms | 0 |
| Astro | アトランタ | 45 | 5.01 ms | 8.80 ms | 36.97 ms | 36.01 ms | 0 |
| Astro | 全体 | 90 | 3.98 ms | 8.73 ms | 36.97 ms | 36.01 ms | 0 |
| Hono と D1 の直接読み取り | 成田 | 45 | 1.49 ms | 2.49 ms | 5.46 ms | 6.41 ms | 0 |
| Hono と D1 の直接読み取り | アトランタ | 45 | 1.81 ms | 3.92 ms | 6.50 ms | 7.44 ms | 0 |
| Hono と D1 の直接読み取り | 全体 | 90 | 1.74 ms | 3.61 ms | 6.50 ms | 7.44 ms | 0 |

Hono に切り替えただけの版は、記事なしの成田45件で p95 4.78 ms、p99 16.09 ms だった。公開の読み取りを D1 の直接クエリに移し、Worker を minify した版は同じ合成データ条件の比較で 618.32 KiB から 31.29 KiB になった。両拠点で p95 7 ms 以下・p99 9 ms 以下を達成した。観測時間は短く、継続運用中の分布は別途観測する。

[アトランタでの Astro の試験](https://github.com/polyester-CTRL/PersonalJournal/actions/runs/48810107689) · [アトランタでの Hono の試験](https://github.com/polyester-CTRL/PersonalJournal/actions/runs/48810324230)
