#!/usr/bin/env bash
# The only real Docker command here is Compose config with a temporary .env.
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/bin"
cp docker-compose.yml "$work/"
ln -s "$(type -P docker)" "$work/compose-cli"
sed -e "s|/usr/local/sbin/nerdhub-app-action|$work/vm|g" \
    -e "s|/home/poadmin/NerdHub-Docker|$work|g" -e "s|/home/poadmin|$work|g" \
    -e "s|PATH=/usr/bin:/bin|PATH=$work/bin:/usr/bin:/bin|g" \
    maintenance/nerdhub-app-action >"$work/vm"
cd "$work"
cat >bin/mock <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "${0##*/} $*" in
    'docker compose -p nerdhub-docker --env-file .env -f docker-compose.yml -f - config --format json')
        exec ./compose-cli compose --env-file .env -f docker-compose.yml -f - config --format json ;;
    'git pull --ff-only')
        echo git >>calls
        if [[ -e update.yml ]]; then mv update.yml docker-compose.yml; fi ;;
    'docker image inspect '*)
        [[ $5 == ghcr.io/thenerdshub/nerdhub-*:latest ]]
        if [[ -e mismatch && $5 == *-discord:latest ]]; then echo VERSION=other
        else echo VERSION=test; fi ;;
    'docker compose -p nerdhub-docker --env-file .env -f docker-compose.yml '*)
        shift 7
        case "$*" in
            'pull app discord') echo images >>calls ;;
            'up -d --no-deps --no-build --pull never --wait --wait-timeout 90 '*) echo "${!#}" >>calls ;;
            'exec -T discord node -p process.env.VERSION') echo test ;;
            'exec -T discord node --input-type=module -e '*) echo registration >>calls ;;
            *) exit 2 ;;
        esac ;;
    'curl '*) echo '{"status":"Ready","version":"test"}' ;;
    *) exit 2 ;;
esac
MOCK
chmod +x vm bin/mock
for command in docker git curl; do ln -s mock "bin/$command"; done

cat >base.env <<'ENV'
BACKEND_MONGO_URI=placeholder
NERDHUB_API_TOKEN=placeholder
DISCORD_BOT_TOKEN=placeholder
MONGO_INITDB_ROOT_USERNAME=placeholder
MONGO_INITDB_ROOT_PASSWORD=placeholder
ENV
global='DISCORD_COMMAND_SCOPE="global"'
deploy() {
    : >calls
    cp base.env .env
    printf '%s\n' "$@" >>.env
    env -i ./vm deploy >output 2>&1
}
reject() {
    local expected=$1
    shift
    if deploy "$@"; then echo "Expected rejection for $expected." >&2; exit 1; fi
    grep -Fq "$expected" output
    if grep -Fq placeholder output; then echo 'VM helper printed private configuration.' >&2; exit 1; fi
}

printf -v digest 'sha256:%064d' 1
for component in app discord; do
    reject "latest $component image" "$global" "${component^^}_IMAGE=\"ghcr.io/thenerdshub/nerdhub-$component@$digest\""
    test ! -s calls
done
for scope in '' DISCORD_COMMAND_SCOPE=guild DISCORD_COMMAND_SCOPE=unknown; do
    reject DISCORD_COMMAND_SCOPE "$scope"
    test ! -s calls
done
reject DISCORD_GUILD_ID "$global" 'DISCORD_GUILD_ID=123'
test ! -s calls
for binding in APP_PORT=9005 APP_BIND=192.0.2.10; do
    reject '127.0.0.1:9004' "$global" "$binding"
    test ! -s calls
done
reject 'Unable to validate' "$global" 'DISCORD_BOT_TOKEN='
test ! -s calls
# Reading the current version does not require a deployment opt-in.
env -i ./vm status >output
grep -Fxq 'Ready test' output
cp base.env .env
echo "$global" >>.env
for setting in DISCORD_GUILD_ID=123 APP_PORT=9005 APP_BIND=192.0.2.10; do
    if env -i "$setting" ./vm deploy >output 2>&1; then exit 1; fi
    grep -Fq 'Shell overrides' output
done
if env -i ./vm deploy guild >output 2>&1; then exit 1; fi
grep -Fq 'global commands only' output
test ! -s calls

# The fast-forward can change the actual images selected by Compose.
cp docker-compose.yml original.yml
sed 's/nerdhub-app:latest/nerdhub-app:custom/' original.yml >update.yml
reject 'latest app image' "$global"
test "$(cat calls)" = git
mv original.yml docker-compose.yml

touch mismatch
reject 'different releases' "$global"
test "$(cat calls)" = $'git\nimages'
unlink mismatch
deploy "$global" 'APP_IMAGE=ghcr.io/thenerdshub/nerdhub-app:latest'
test "$(cat calls)" = $'git\nimages\napp\ndiscord\nregistration'
grep -Fxq 'Discord test' output
echo 'VM helper rejected pinned images, wrong readiness bindings, conflicting command scope and a mixed release before any simulated restart.'
