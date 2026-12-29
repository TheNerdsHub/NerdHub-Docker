#!/usr/bin/env bash
# Only Compose config is called. No containers or deployment credentials.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
cp setup.sh docker-compose.yml compose.local.yml stack.env runtime.env "$temp"
cd "$temp"
export COMPOSE_DISABLE_ENV_FILE=1
unset APP_IMAGE DISCORD_IMAGE APP_PORT MONGO_IMAGE IMGPROXY_IMAGE
printf 'APP_IMAGE=ghcr.io/thenerdshub/nerdhub-app@sha256:%064d\nDISCORD_IMAGE=ghcr.io/thenerdshub/nerdhub-discord@sha256:%064d\n' 1 2 > release.env
mkdir defaults
cp setup.sh docker-compose.yml defaults/
( cd defaults && printf 'n\nplaceholder-token\n\nn\n\n\n\n' | ./setup.sh && docker compose --env-file .env config --images >images ) >output 2>&1
for image in ghcr.io/thenerdshub/nerdhub-app ghcr.io/thenerdshub/nerdhub-discord mongo ghcr.io/imgproxy/imgproxy; do
    grep -Fxq "$image:latest" defaults/images
    grep -Fq "=$image:latest" stack.env
    grep -Fq ":-$image:latest}" -- docker-compose.yml
done
cat runtime.env >>release.env
printf 'n\nplaceholder-token\n\nn\n\n\n\n' | ./setup.sh --release release.env >output 2>&1
test "$(stat -c %a .env)" = 600
grep -q '^MONGO_IMAGE="mongo:8.0.40@sha256:' .env
docker compose --env-file .env -f docker-compose.yml -f compose.local.yml config --images >images
grep -Fxq 'nerdhub-app:local' images
grep -Fxq 'nerdhub-discord:local' images
grep -Fxq 'STEAMGRIDDB_API_KEY=""' .env
printf '\n\n\ny\n\n\n\n\n\nplaceholder-grid-key\ny\n' | ./setup.sh >>output 2>&1
grep -Fxq 'STEAMGRIDDB_API_KEY="placeholder-grid-key"' .env
docker compose --env-file .env config > rendered
test "$(grep -Fc 'placeholder-grid-key' rendered)" = 1
grep -Fq 'SteamGridDb__ApiKey: placeholder-grid-key' rendered
mv .env.previous .env
sed -i -e 's|^MONGO_IMAGE=.*|MONGO_IMAGE=mongo:8.0-custom|' -e 's|^IMGPROXY_URL=.*|IMGPROXY_URL=|' \
    -e 's|^ITAD_API_KEY=.*|ITAD_API_KEY="placeholder-$$-key#=!"|' -e 's|^IGDB_CLIENT_ID=.*|IGDB_CLIENT_ID=placeholder-id|' \
    -e 's|^STEAM_STORE_COUNTRY=.*|STEAM_STORE_COUNTRY=ca|' -e 's|^STEAM_STORE_CURRENCY=.*|STEAM_STORE_CURRENCY=CAD|' \
    -e 's|^COMMUNITY_CALENDAR_URL=.*|COMMUNITY_CALENDAR_URL=https://calendar.example.org/a?x=123\&y=2|' .env
cat >>.env <<'DATA'
# Custom settings an older setup knows nothing about.
CUSTOM_KEY='$(touch should-not-exist)'
OTHER="placeholder \"quoted\" value"
DATA
cp .env original
printf '\n\n\nn\n' | ./setup.sh >>output 2>&1
cmp .env original
test ! -e .env.previous
printf '\n9911\n\nn\ny\n' | ./setup.sh >>output 2>&1
cmp .env.previous original
test "$(stat -c %a .env.previous)" = 600
sed 's/^APP_PORT=.*/APP_PORT="9911"/' original | cmp - .env
grep -q 'Update APP_PORT' output
cp .env after
printf '\n9912\n\nn\nn\n' | ./setup.sh >>output 2>&1 && exit 1
cmp .env after
cmp .env.previous original
sed -i -e 's/01$/03/' -e 's/02$/04/' release.env
printf '\n\n\nn\ny\n' | ./setup.sh --release release.env >>output 2>&1
cmp after .env.previous
diff <(grep -Ev '^(APP_IMAGE|DISCORD_IMAGE)=' after) <(grep -Ev '^(APP_IMAGE|DISCORD_IMAGE)=' .env)
grep -q '03"$' .env
grep -q '04"$' .env
cp .env release-install
sed -i 's|^MONGO_IMAGE=.*|MONGO_IMAGE=mongo:latest|' release.env
./setup.sh --release release.env </dev/null >>output 2>&1 && exit 1
cmp release-install .env
mkdir local
cp setup.sh runtime.env docker-compose.yml local/
( cd local && printf 'n\nplaceholder-token\n\nn\n\n\n\n\n' | ./setup.sh --local ) >>output 2>&1
grep -Fxq 'APP_IMAGE="nerdhub-app:local"' local/.env
mkdir oidc
cp setup.sh docker-compose.yml oidc/
( cd oidc && printf 'n\nplaceholder-token\n\ny\nhttps://auth.example.org/\napp\nplaceholder-secret\n\nadmins\nhttps://auth.example.org/if/user/#/settings\n\n\n\n\n' | ./setup.sh ) >>output 2>&1
grep -Fxq 'OIDC_PROFILE_SETTINGS_URL="https://auth.example.org/if/user/#/settings"' oidc/.env
( cd oidc && docker compose --env-file .env config | grep -Fq 'Auth__ProfileSettingsUrl: https://auth.example.org/if/user/#/settings' )
test ! -e should-not-exist
if grep -qE 'placeholder|mongodb://|key#|should-not-exist|calendar.example' output; then
    echo 'Setup printed private configuration.' >&2
    exit 1
fi
echo 'Setup preserved custom values, secrets, pinned overrides, permissions and rollback copies.'
