# ローカル実インスタンス連合試験

Mastodon 5.0.0 と Misskey 2026.11.1 を Docker Compose で起動し、内部ネットワークで接続します。Docker Engine、Compose、Bash、OpenSSL が必要です。Windows では Ubuntu WSL 内で実行できます。次のコマンドはこのディレクトリで実行します。

```sh
bash start.sh
# Personal Journal を同じネットワークで試験する
bash start.sh --journal
# Personal Journal と各サーバーの経路だけを試験する
bash start.sh --journal-only
```

`mastodon.test`、`misskey.test`、`journal.test` の名前解決には Docker の内部 DNS だけを使います。Caddy は生成したローカル CA の証明書を使います。ホストにポートを公開せず、インターネット上のインスタンスには配送しません。イメージと依存パッケージの初回取得にはネットワークが必要です。

試験プログラムは、相手側 API でアカウントを解決できるかを調べます。両側のフォロー状態、試験投稿の表示、フォローを解除した後の状態も確認します。Personal Journal は試験専用の Workers 互換ランタイムと一時 D1 を使います。

試験を止めるときは `docker compose --profile journal stop` を実行します。ローカル証明書とテスト用認証情報は Git の管理対象外である `.state/` に残ります。Mastodon と Misskey のデータ、Journal の試験用 Actor 鍵は、この Compose プロジェクト専用のボリュームに残ります。

[Mastodon の設定資料](https://docs.joinmastodon.org/admin/config/) · [Misskey の Docker Compose 資料](https://misskey-hub.net/docs/install/docker)
