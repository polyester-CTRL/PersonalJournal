#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
umask 077
bash prepare.sh
docker compose config --quiet
case "${1:-}" in
  '') docker compose up -d ;;
  --journal|--journal-only) docker compose --profile journal up -d --build ;;
  *) echo 'Usage: bash start.sh [--journal|--journal-only]' >&2; exit 2 ;;
esac
if [[ ! -s .state/credentials/mastodon-token ]]; then
  if ! docker compose exec -T mastodon bin/tootctl accounts create alice --email alice@mastodon.test --confirmed >/dev/null 2>&1; then
    docker compose exec -T mastodon bundle exec rails runner 'abort "Lab account is missing" unless Account.find_local("alice")'
  fi
  docker compose exec -T mastodon bundle exec rails runner '
    user = Account.find_local("alice").user
    app = Doorkeeper::Application.find_or_create_by!(name: "Journal federation smoke test") do |record|
      record.redirect_uri = "urn:ietf:wg:oauth:2.0:oob"
      record.scopes = "read write follow"
    end
    credential = Doorkeeper::AccessToken.create!(
      resource_owner_id: user.id, application: app, scopes: "read write follow"
    )
    puts "LAB_MASTODON_TOKEN=#{credential.plaintext_token}"
  ' | sed -n 's/^LAB_MASTODON_TOKEN=//p' > .state/credentials/mastodon-token
  test -s .state/credentials/mastodon-token
fi
docker compose exec -T mastodon bin/tootctl accounts modify alice --approve >/dev/null
if [[ "${1:-}" != --journal-only ]]; then
  docker compose run --rm --no-deps verify
fi
if [[ "${1:-}" == --journal || "${1:-}" == --journal-only ]]; then
  docker compose run --rm --no-deps verify python -u /lab/verify.py --journal-only
fi
