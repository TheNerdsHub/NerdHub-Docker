# NerdHub Deployment

Compose runs the unified ASP.NET Core and SvelteKit app, the Discord gateway bot, and MongoDB. Only the app publishes a host port. The browser uses same-origin `/api` requests, and the bot uses `http://app:8080` on the Compose network.

## Fresh Production Install

On a host with Docker Compose and OpenSSL, clone this repository and run setup:

```sh
git clone https://github.com/TheNerdsHub/NerdHub-Docker.git
cd NerdHub-Docker
./setup.sh
docker compose up -d --pull always
```

Setup generates the MongoDB credentials and the shared app and bot API token. It
prompts for the Discord bot token, an optional Steam Web API key for library
imports, and OIDC settings if you enable sign-in. It validates the configuration
with Compose and saves it to the gitignored `.env` file with owner-only permissions.
For manual setup, copy `stack.env` to `.env` and fill in the values.

All three images default to `:latest` for a fresh install. The app tag tracks the
latest published unified release. Before pulling a newer MongoDB image for an
existing volume, check the version change and follow MongoDB's upgrade procedure.
See [Existing Deployment](#existing-deployment) for reusing a database.

The app listens at `http://127.0.0.1:9004` by default. For browser sign-in, configure
the HTTPS ingress and OIDC redirect URI as described under [Existing Deployment](#existing-deployment).

## Direct LAN access

For a trusted network, set `APP_BIND` to the server LAN address or `0.0.0.0` for
all IPv4 interfaces. Setup prompts for the bind address and host port and keeps
existing values when you press Enter. To apply a change to an existing deployment,
edit `.env` and run these commands from the Compose directory.

```sh
docker compose up -d --no-deps --force-recreate app
docker compose port app 8080
```

For `0.0.0.0:9004`, open `http://<server-lan-ip>:9004` from the other machine.
Keep access limited to trusted networks, especially when OIDC is off.

## Browser access

Leave the OIDC settings blank for a trusted private network. Anyone who can reach
the app can read and delete quotes, edit account mappings, and start updates.
Use **Admin → Identity Mapping** to associate each Steam ID with a Discord ID.
The bot uses those mappings for shared games. Its API token is independent of OIDC.

To require sign-in, set `OIDC_AUTHORITY`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET`
together. A partial configuration stops startup. With OIDC enabled, everyone can
browse games, signed-in members can read quotes, and only the account matching
`OIDC_ADMIN_SUBJECT` can administer the app. Leaving that subject blank grants
no browser account admin access.

**Upgrading from password-based access** — The previous password and LAN HTTP
settings are ignored. Remove them from your environment file. Configure OIDC before
upgrading if you need restricted access. Re-register Discord commands in their
original scope to remove the retired `/link-steam` command.

## Local Build

Keep the four NerdHub checkouts side by side, with their usual repository names. With Docker Compose and Buildx installed, copy the values in `stack.env` into an untracked environment file, replace the sample values, then run:

```sh
docker compose --env-file /path/to/nerdhub.env -f docker-compose.yml -f compose.local.yml up -d --build
```

The app defaults to `http://127.0.0.1:9004`. The app container uses secure login cookies in production, so configure HTTPS for browser sign-in. For frontend development, Vite proxies `/api` to the backend on port 5172.

## Existing Deployment

If you run `./setup.sh` for an existing deployment, select the existing-volume option
and enter the current MongoDB image and credentials. Retain the project name and
apply the remaining deployment settings below before starting Compose.

1. Retain the current Compose project name so `mongo-data` resolves to the existing volume. Back up and verify the Mongo data, set `MONGO_IMAGE` to the current database version, and confirm the game document IDs satisfy the backend’s [Mongo migration requirements](https://github.com/TheNerdsHub/NerdHub-Backend#game-identity).
2. Configure `BACKEND_MONGO_URI` with the existing database credentials and the hostname `mongo:27017`. Keep the password and Discord bot token in deployment secrets. Set `NERDHUB_API_TOKEN` to a new random secret used only between the app and bot.
3. Set `APP_IMAGE` and `DISCORD_IMAGE` to the matching release tags. The unified app workflow builds from explicit backend and frontend refs in this repository's Actions tab. The Discord release must include support for `NERDHUB_API_TOKEN`.
4. Point the HTTPS ingress at the app port. To enable Authentik, set `OIDC_AUTHORITY`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and `OIDC_ADMIN_SUBJECT` to the admin account's OIDC subject value. Register `https://your-nerdhub-host/signin-oidc` as the redirect URI. If the ingress terminates TLS, set `APP_TRUSTED_PROXY` to its source IP as seen by Kestrel and forward the public Host and HTTPS scheme.
5. Validate and start Compose with `docker compose --env-file /path/to/nerdhub.env config --quiet` and `docker compose --env-file /path/to/nerdhub.env up -d --remove-orphans`. Verify library browsing, OIDC login if enabled, admin updates, quote capture, and bot commands. Avoid `down -v` when retaining the database and session keys.

The app persists its login encryption keys in `app-keys` and update jobs in MongoDB. The web UI uses Steam image URLs directly.

Set any of the optional `COMMUNITY_*_URL` variables in `stack.env` to show those home-page links.

Set `NERDHUB_PUBLIC_URL` in your Compose environment to the address members use to open NerdHub (for example `https://hub.example.org`). The Discord bot uses it to link `/bracket status` embeds to the full bracket.

## Steam Store Prices

The app uses one Steam Store region for both metadata and bulk price requests. Set
`STEAM_STORE_COUNTRY` and `STEAM_STORE_CURRENCY` together. The defaults are `us` and
`USD`. Prices are the Store's regional prices. The app makes no exchange-rate requests.
After deployment, run a price refresh from the Admin page to replace older mixed-currency
records. Until then, older prices are marked unverified and excluded from price ranking.

## End-to-End Tests

Run `./tests/e2e/run.sh` from this repository to exercise every API operation, Chromium user
flows, and compiled Discord handlers against a disposable stack. See the
[test suite guide](tests/e2e/README.md) for prerequisites, filtered runs, and reports.

## Mobile Catalog Benchmark

Run `./tests/mobile-benchmark/run.sh` to measure the unified app with the mobile catalog
benchmark. The [benchmark guide](tests/mobile-benchmark/README.md) describes the controls,
measurements, and output.

## Publishing and Rollout

The About page shows deployed and published versions for the unified app and
Discord bot. It checks the GHCR images tagged `latest` and caches published
versions for five minutes. The app reads the deployed Discord version on the
Compose network.

**Publish unified app image** runs on pushes to `main` in this repository. Backend
and Frontend also dispatch it after their `main` checks pass. These automatic
releases use the current `main` of Backend, Frontend, and Discord. To release
specific refs, run the workflow manually from the Actions tab on `main`.

Set the `NERDHUB_RELEASE_TOKEN` Actions secret in both source repositories to enable
cross-repository dispatch. Use a fine-grained GitHub token with access to
`TheNerdsHub/NerdHub-Docker` and **Actions: Read and write** permission on that repository.

After the unit and end-to-end suites pass, the workflow publishes the exact tested
image to GHCR and tags this repository with the same version. Tags use Central Time
in the form `vYYYY.MM.DD.HHMMSS-<run-id>.<attempt>`. The Git tag records the
source commits and image digest. The workflow then sets `latest` to that digest.

On the server, `docker compose up -d --pull always` picks up the latest release.
To roll back a deployment, set `APP_IMAGE` to a previous verified digest and
start Compose again. To roll back the shared `latest` tag, run **Promote staged
app to production** with the verified digest.

The standalone `ghcr.io/thenerdshub/nerdhub-backend` and
`ghcr.io/thenerdshub/nerdhub-frontend` packages are deprecated. Migrate existing
deployments to `ghcr.io/thenerdshub/nerdhub-app` using the
[deployment steps](#existing-deployment).
