#!/bin/sh
set -eu
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -sha256 -subj '/CN=NerdHub E2E CA' \
    -keyout "$tmp/ca.key" -out /certs/ca.pem
openssl req -new -newkey rsa:2048 -nodes -subj '/CN=app' \
    -keyout /certs/server.key -out "$tmp/server.csr"
cat > "$tmp/extensions" <<'EXT'
subjectAltName=DNS:app,DNS:app.nerdhub.test,DNS:production,DNS:fixtures,DNS:api.steampowered.com,DNS:store.steampowered.com,DNS:api.isthereanydeal.com,DNS:id.twitch.tv,DNS:api.igdb.com,DNS:images.igdb.com,DNS:shared.fastly.steamstatic.com,DNS:www.steamgriddb.com,DNS:cdn2.steamgriddb.com
extendedKeyUsage=serverAuth
EXT
openssl x509 -req -days 2 -sha256 -in "$tmp/server.csr" -CA /certs/ca.pem -CAkey "$tmp/ca.key" \
    -CAcreateserial -CAserial "$tmp/ca.srl" -extfile "$tmp/extensions" -out /certs/server.pem
openssl pkcs12 -export -inkey /certs/server.key -in /certs/server.pem -out /certs/server.pfx \
    -passout pass:fixture-certificate
chmod 644 /certs/ca.pem /certs/server.pfx
