#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
umask 077
mkdir -p .state/tls .state/credentials
if [[ ! -s .state/tls/ca.crt ]]; then
  openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 30 -subj '/CN=Journal Local Test CA' \
    -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' \
    -keyout .state/tls/ca.key -out .state/tls/ca.crt 2>/dev/null
fi
if [[ ! -s .state/tls/server.crt ]] ||
  ! openssl x509 -in .state/tls/server.crt -checkhost journal.test -noout | grep -q 'does match'; then
  openssl req -new -newkey rsa:2048 -nodes -subj '/CN=mastodon.test' \
    -keyout .state/tls/server.key -out .state/tls/server.csr 2>/dev/null
  printf '%s\n' 'basicConstraints=critical,CA:FALSE' 'extendedKeyUsage=serverAuth' \
    'subjectAltName=DNS:mastodon.test,DNS:misskey.test,DNS:journal.test' > .state/tls/extensions
  openssl x509 -req -days 30 -sha256 -in .state/tls/server.csr -CA .state/tls/ca.crt \
    -CAkey .state/tls/ca.key -CAcreateserial -extfile .state/tls/extensions -out .state/tls/server.crt 2>/dev/null
fi
if [[ ! -s .state/mastodon.env ]]; then
  mastodon_password=$(openssl rand -hex 32)
  printf 'POSTGRES_PASSWORD=%s\n' "$mastodon_password" > .state/mastodon-db.env
  {
    printf 'DB_PASS=%s\n' "$mastodon_password"
    printf 'SECRET_KEY_BASE=%s\n' "$(openssl rand -hex 64)"
    for name in ACTIVE_RECORD_ENCRYPTION_PRIMARY_KEY ACTIVE_RECORD_ENCRYPTION_DETERMINISTIC_KEY ACTIVE_RECORD_ENCRYPTION_KEY_DERIVATION_SALT; do
      printf '%s=%s\n' "$name" "$(openssl rand -hex 32)"
    done
  } > .state/mastodon.env
fi
if [[ ! -s .state/misskey-db.env ]]; then
  misskey_password=$(openssl rand -hex 32)
  printf 'POSTGRES_PASSWORD=%s\n' "$misskey_password" > .state/misskey-db.env
fi
misskey_password=$(sed -n 's/^POSTGRES_PASSWORD=//p' .state/misskey-db.env)
cat > .state/misskey.yml <<EOF
url: https://misskey.test
port: 3000
id: aidx
db:
  host: misskey-db
  port: 5432
  db: misskey
  user: misskey
  pass: $misskey_password
redis:
  host: redis
  port: 6379
  prefix: journal_local_misskey
allowedPrivateNetworks:
  - '172.29.93.10/32'
EOF
if [[ ! -s .state/credentials/misskey-password ]]; then
  openssl rand -hex 32 > .state/credentials/misskey-password
fi
# These three files are mounted only into this lab's containers.
chmod a+r .state/tls/ca.crt .state/tls/server.crt .state/misskey.yml
