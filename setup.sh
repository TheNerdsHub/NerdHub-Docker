#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"

fail() {
    printf '%s\n' "$*" >&2
    exit 1
}

ask() {
    local name=$1 prompt=$2 required=${3:-no} secret=${4:-no}
    local -a flags=(-r -p "$prompt")
    if [[ $secret == yes ]]; then
        flags+=(-s)
    fi
    while true; do
        IFS= read "${flags[@]}" "$name" || fail "Setup cancelled."
        if [[ $secret == yes && -t 0 ]]; then
            printf '\n' >&2
        fi
        if [[ $required == no || -n ${!name} ]]; then
            return
        fi
        printf 'A value is required.\n' >&2
    done
}

confirm() {
    local answer
    while true; do
        ask answer "$1 [y/N] "
        case ${answer,,} in
            y|yes) return 0 ;;
            n|no|'') return 1 ;;
            *) printf 'Enter yes or no.\n' >&2 ;;
        esac
    done
}

url_encode() {
    local LC_ALL=C value=$1 char i
    for ((i = 0; i < ${#value}; i++)); do
        char=${value:i:1}
        case $char in
            [a-zA-Z0-9.~_-]) printf '%s' "$char" ;;
            *) printf '%%%02X' "'$char" ;;
        esac
    done
}

write_env() {
    local value=$2
    value=${value//\\/\\\\}
    value=${value//\"/\\\"}
    value=${value//\$/\$\$}
    printf '%s="%s"\n' "$1" "$value"
}

command -v openssl >/dev/null || fail "Install OpenSSL to generate deployment secrets."
docker compose version >/dev/null 2>&1 || fail "Install Docker Compose to run setup."

replace=no
if [[ -e .env || -L .env ]]; then
    confirm 'Replace the existing .env?' || fail "Kept the existing .env."
    replace=yes
fi

if confirm 'Reuse an existing MongoDB volume?'; then
    ask mongo_image 'Current MongoDB image (for example mongo:8.0): ' yes
    ask mongo_username 'Existing MongoDB root username: ' yes
    ask mongo_password 'Existing MongoDB root password: ' yes yes
else
    mongo_image=mongo:latest
    mongo_username=nerdhub
    mongo_password=$(openssl rand -hex 32)
fi
mongo_uri="mongodb://$(url_encode "$mongo_username"):$(url_encode "$mongo_password")@mongo:27017/?authSource=admin"
api_token=$(openssl rand -hex 32)

ask discord_token 'Discord bot token: ' yes yes
ask steam_key 'Steam Web API key for library imports (optional): ' no yes
configure_oidc=no
printf '%s\n' 'Without OIDC, everyone who can reach the app has full admin access.'
if confirm 'Configure OIDC sign-in?'; then
    configure_oidc=yes
    ask oidc_authority 'OIDC authority URL: ' yes
    ask oidc_client_id 'OIDC client ID: ' yes
    ask oidc_client_secret 'OIDC client secret: ' yes yes
    ask oidc_admin_subject 'OIDC admin subject (optional): '
    ask trusted_proxy 'HTTPS reverse proxy source IP as seen by the app (optional): '
fi

# Read only the published port settings. Never source a deployment .env as shell code.
app_bind=127.0.0.1
app_port=9004
if [[ $replace == yes ]]; then
    while IFS='=' read -r key value || [[ -n $key ]]; do
        value=${value//\"/}
        value=${value//\'/}
        case $key in
            APP_BIND) app_bind=${value:-127.0.0.1} ;;
            APP_PORT) app_port=${value:-9004} ;;
        esac
    done < .env
fi
printf '%s\n' 'Use 0.0.0.0 for direct access on all IPv4 interfaces, a server LAN IP for one interface, or 127.0.0.1 for local access.'
ask bind_input "App bind address [$app_bind]: "
ask port_input "App host port [$app_port]: "
app_bind=${bind_input:-$app_bind}
app_port=${port_input:-$app_port}
[[ $app_port =~ ^[1-9][0-9]{0,4}$ && $app_port -le 65535 ]] || fail "Invalid host port."
ask public_url 'NerdHub browser URL for Discord bracket links (optional, e.g. https://hub.example.org): '

env_file=$(mktemp .env.setup.XXXXXX)
trap 'rm -f -- "$env_file"' EXIT
{
    write_env APP_BIND "$app_bind"
    write_env APP_PORT "$app_port"
    write_env APP_IMAGE ghcr.io/thenerdshub/nerdhub-app:latest
    write_env DISCORD_IMAGE ghcr.io/thenerdshub/nerdhub-discord:latest
    write_env MONGO_IMAGE "$mongo_image"
    write_env MONGO_INITDB_ROOT_USERNAME "$mongo_username"
    write_env MONGO_INITDB_ROOT_PASSWORD "$mongo_password"
    write_env BACKEND_MONGO_URI "$mongo_uri"
    write_env NERDHUB_API_TOKEN "$api_token"
    write_env DISCORD_BOT_TOKEN "$discord_token"
    write_env NERDHUB_PUBLIC_URL "$public_url"
    write_env BACKEND_STEAM_API_KEY "$steam_key"
    if [[ $configure_oidc == yes ]]; then
        write_env OIDC_AUTHORITY "$oidc_authority"
        write_env OIDC_CLIENT_ID "$oidc_client_id"
        write_env OIDC_CLIENT_SECRET "$oidc_client_secret"
        write_env OIDC_ADMIN_SUBJECT "$oidc_admin_subject"
        write_env APP_TRUSTED_PROXY "$trusted_proxy"
    fi
} >"$env_file"

docker compose --env-file "$env_file" -f docker-compose.yml config --quiet
if [[ $replace == yes ]]; then
    mv -fT -- "$env_file" .env
else
    ln -T -- "$env_file" .env || fail "Could not create .env. Check whether it already exists."
fi

printf '%s\n' 'Created .env. Start NerdHub with docker compose up -d --pull always.'
