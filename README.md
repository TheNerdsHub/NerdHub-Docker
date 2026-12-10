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

## Temporary Local Admin

For browser administration before OIDC is ready, generate a random password and its hash:

```sh
password=$(openssl rand -hex 32)
printf 'Save this local admin password: %s\n' "$password"
printf 'LOCAL_ADMIN_PASSWORD_SHA256=%s\n' "$(printf '%s' "$password" | sha256sum | cut -d ' ' -f 1)"
unset password
```

Save the password in your password manager and add the `LOCAL_ADMIN_PASSWORD_SHA256`
line to the existing `.env`. Apply it with `docker compose up -d app`.

Open NerdHub over HTTPS or connect through an SSH tunnel and open
`http://localhost:9004` in a browser that supports secure cookies on localhost.
For the default port and bind address, run
`ssh -N -L 9004:127.0.0.1:9004 your-user@nerdhub-host` on your computer.

For a private LAN deployment, set `LOCAL_ADMIN_ALLOW_LAN_HTTP=true` in `.env`
and recreate the app. Open `http://<private-ip>:9004` directly on the LAN. This
sends the password and session cookie without HTTPS encryption. Remove the
setting and local admin password hash before exposing the app to the internet.

Choose **Sign in** and enter the generated password. The local session opens the
Admin screen. Completing the OIDC configuration disables local sign-in and
invalidates local admin sessions. Removing the hash and recreating the app also
revokes local access.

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
5. Validate and start Compose with `docker compose --env-file /path/to/nerdhub.env config --quiet` and `docker compose --env-file /path/to/nerdhub.env up -d --remove-orphans`. Verify library browsing, OIDC login, admin updates, quote capture, and bot commands. Avoid `down -v` when retaining the database and session keys.

The public game library works without OIDC. Quote history requires sign-in, and browser writes require the configured admin account. The app persists its login encryption keys in `app-keys` and update jobs in MongoDB. The web UI uses Steam image URLs directly.

Set any of the optional `COMMUNITY_*_URL` variables in `stack.env` to show those home-page links.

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
