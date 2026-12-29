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

mongo_image=mongo:latest
proxy_image=ghcr.io/imgproxy/imgproxy:latest
release_mongo=
release_proxy=
app_image=
discord_image=
release=
case ${1:-} in
    --local) [[ $# == 1 ]] || fail 'Usage: setup.sh --local'
        app_image=nerdhub-app:local; discord_image=nerdhub-discord:local ;;
    --release) [[ $# == 2 && -n $2 ]] || fail 'Usage: setup.sh --release PATH'; release=$2 ;;
    '') ;;
    *) fail 'Usage: setup.sh [--release PATH | --local]' ;;
esac
if [[ -n $release ]]; then
    [[ -f $release ]] || fail 'Release manifest unavailable.'
    while IFS='=' read -r key value || [[ -n $key ]]; do
        case $key in
            APP_IMAGE) [[ -z $app_image ]] || fail 'Duplicate APP_IMAGE.'; app_image=$value ;;
            MONGO_IMAGE) [[ -z $release_mongo ]] || fail 'Duplicate MONGO_IMAGE.'; release_mongo=$value ;;
            IMGPROXY_IMAGE) [[ -z $release_proxy ]] || fail 'Duplicate IMGPROXY_IMAGE.'; release_proxy=$value ;;
            DISCORD_IMAGE) [[ -z $discord_image ]] || fail 'Duplicate DISCORD_IMAGE.'; discord_image=$value ;;
        esac
    done < "$release"
    [[ $app_image =~ ^ghcr.io/thenerdshub/nerdhub-app@sha256:[a-f0-9]{64}$ &&
       $discord_image =~ ^ghcr.io/thenerdshub/nerdhub-discord@sha256:[a-f0-9]{64}$ ]] ||
        fail 'Provide a release.env containing both verified image digests.'
    if [[ -n $release_mongo || -n $release_proxy ]]; then
        [[ $release_mongo =~ ^mongo:[0-9]+[.][0-9]+[.][0-9]+@sha256:[a-f0-9]{64}$ &&
           $release_proxy =~ ^ghcr.io/imgproxy/imgproxy:v[0-9]+[.][0-9]+[.][0-9]+@sha256:[a-f0-9]{64}$ ]] ||
            fail 'Expected a pinned MongoDB and imgproxy image in release.env.'
        mongo_image=$release_mongo
        proxy_image=$release_proxy
    fi
fi
env_file=$(mktemp .env.setup.XXXXXX)
trap 'rm -f -- "$env_file" "$env_file.next" "$env_file.backup"' EXIT
validate() {
    if ! docker compose --env-file "$env_file" -f docker-compose.yml config --quiet >/dev/null 2>&1; then
        fail 'Compose validation failed. Kept the original configuration. Check the required settings in stack.env.'
    fi
}

# Replace exactly one assignment. Retain unknown keys, quoting, comments and
# literal dollars. Refuse ambiguous edits to multiline/duplicate settings.
replace_value() {
    local key=$1 value=$2 line result
    line=$(write_env "$key" "$value")
    result=$(REPLACEMENT="$line" awk -v key="$key" '
        /^[ \t]*($|#)/ {print; next}
        {
            if ($0 !~ /^[ \t]*(export[ \t]+)?[A-Za-z_][A-Za-z_0-9]*[ \t]*=/) exit 2
            rhs=$0; sub(/^[^=]*=[ \t]*/, "", rhs)
            quote=substr(rhs,1,1)
            if (quote=="\047" || quote=="\"") {
                closed=0
                for(i=2;i<=length(rhs);i++) {
                    if(substr(rhs,i,1)=="\\") i++
                    else if(substr(rhs,i,1)==quote) { closed=1; break }
                }
                if (!closed) exit 2
            }
            if ($0 ~ "^[ \\t]*(export[ \\t]+)?" key "[ \\t]*=") {
                if (found++) exit 2
                print ENVIRON["REPLACEMENT"]
            } else print
        }
        END {
            if (!found) print ENVIRON["REPLACEMENT"]
            print (found ? "Update" : "Add") > "/dev/stderr"
        }
    ' "$env_file" 2>&1 > "$env_file.next") || fail "Could not safely edit $key. Check for duplicate or multiline settings."
    if ! cmp -s "$env_file" "$env_file.next"; then
        printf '  %s %s (value hidden)\n' "$result" "$key"
        mv -fT -- "$env_file.next" "$env_file"
    fi
}

if [[ -e .env || -L .env ]]; then
    [[ -f .env && ! -L .env ]] || fail 'Setup requires a regular .env file.'
    printf '%s\n' 'Existing deployment. Blank answers keep the current values, including credentials and the database image.'
    original=$(openssl dgst -sha256 .env)
    cat .env > "$env_file"
    if [[ -n $app_image ]]; then
        replace_value APP_IMAGE "$app_image"
        replace_value DISCORD_IMAGE "$discord_image"
    fi
    ask bind_input 'New app bind address (optional): '
    ask port_input 'New app host port (optional): '
    ask public_url 'New public browser URL (optional): '
    [[ -z $bind_input ]] || replace_value APP_BIND "$bind_input"
    if [[ -n $port_input ]]; then
        [[ $port_input =~ ^[1-9][0-9]{0,4}$ && $port_input -le 65535 ]] || fail 'Invalid host port.'
        replace_value APP_PORT "$port_input"
    fi
    [[ -z $public_url ]] || replace_value NERDHUB_PUBLIC_URL "$public_url"
    if confirm 'Update any API keys or Discord token?'; then
        for key in DISCORD_BOT_TOKEN BACKEND_STEAM_API_KEY ITAD_API_KEY IGDB_CLIENT_ID IGDB_CLIENT_SECRET STEAMGRIDDB_API_KEY; do
            ask input "New $key (optional): " no yes
            [[ -z $input ]] || replace_value "$key" "$input"
        done
    fi
    validate
    if cmp -s .env "$env_file"; then
        printf '%s\n' 'No changes. Kept the existing .env.'
        exit 0
    fi
    confirm 'Apply the listed changes and keep the current file as .env.previous?' || fail 'Kept the existing .env.'
    [[ ! -L .env && $(openssl dgst -sha256 .env) == "$original" ]] || fail 'The configuration changed during setup. Run setup again.'
    cat .env > "$env_file.backup"
    mv -fT -- "$env_file.backup" .env.previous
    mv -fT -- "$env_file" .env
    printf '%s\n' 'Updated .env. Previous settings saved to .env.previous.'
    exit 0
fi

if [[ -z $app_image ]]; then
    app_image=ghcr.io/thenerdshub/nerdhub-app:latest
    discord_image=ghcr.io/thenerdshub/nerdhub-discord:latest
fi

if confirm 'Reuse an existing MongoDB volume?'; then
    ask mongo_image 'Current MongoDB image (for example mongo:8.0): ' yes
    ask mongo_username 'Existing MongoDB root username: ' yes
    ask mongo_password 'Existing MongoDB root password: ' yes yes
else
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
    ask oidc_admin_group 'OIDC admin group (optional, e.g. nerdhub-admins): '
    ask oidc_profile_settings 'HTTPS user settings page for Change Picture (optional): '
    ask trusted_proxy 'HTTPS reverse proxy source IP as seen by the app (optional): '
fi

app_bind=127.0.0.1
app_port=9004
printf '%s\n' 'Use 0.0.0.0 for direct access on all IPv4 interfaces, a server LAN IP for one interface, or 127.0.0.1 for local access.'
ask bind_input "App bind address [$app_bind]: "
ask port_input "App host port [$app_port]: "
app_bind=${bind_input:-$app_bind}
app_port=${port_input:-$app_port}
[[ $app_port =~ ^[1-9][0-9]{0,4}$ && $app_port -le 65535 ]] || fail "Invalid host port."
ask public_url 'NerdHub browser URL for Discord games, brackets and health checks (optional, e.g. https://hub.example.org): '

{
    write_env APP_BIND "$app_bind"
    write_env APP_PORT "$app_port"
    write_env APP_IMAGE "$app_image"
    write_env DISCORD_IMAGE "$discord_image"
    write_env IMGPROXY_IMAGE "$proxy_image"
    write_env IMGPROXY_URL /images
    write_env STEAM_STORE_COUNTRY us
    write_env STEAM_STORE_CURRENCY USD
    for key in ITAD_API_KEY IGDB_CLIENT_ID IGDB_CLIENT_SECRET STEAMGRIDDB_API_KEY \
        AUTHENTIK_DIRECTORY_TOKEN AUTHENTIK_MEMBER_GROUP_ID AUTHENTIK_SUBJECT_MODE \
        COMMUNITY_CALENDAR_URL COMMUNITY_FILE_SHARE_URL COMMUNITY_KNOWLEDGE_BASE_URL COMMUNITY_BRACKET_MAKER_URL; do
        write_env "$key" ""
    done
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
        write_env OIDC_ADMIN_GROUP "$oidc_admin_group"
        write_env OIDC_PROFILE_SETTINGS_URL "$oidc_profile_settings"
        write_env APP_TRUSTED_PROXY "$trusted_proxy"
    fi
} >"$env_file"

validate
ln -T -- "$env_file" .env || fail "Could not create .env. Check whether it already exists."
printf '%s\n' 'Created .env. Review the optional settings before starting the stack.'
