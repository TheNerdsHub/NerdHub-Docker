# NerdHub Deployment

Compose runs the unified ASP.NET Core and SvelteKit app, the Discord gateway bot, MongoDB, and imgproxy. Only the app publishes a host port. The browser uses same-origin `/api` requests, and the bot uses `http://app:8080` on the Compose network.

## Fresh Production Install

Use a checkout of NerdHub-Docker on a Linux host with Bash, Docker Compose and OpenSSL. The app, bot, MongoDB and imgproxy default to `latest`. Keep secrets in the separate `.env` file.

```sh
git clone https://github.com/TheNerdsHub/NerdHub-Docker.git
cd NerdHub-Docker
./setup.sh
docker compose pull
docker compose up -d --wait
```

Setup generates the MongoDB credentials and the shared app and bot API token. It
prompts for the Discord bot token,
an optional Steam Web API key and OIDC settings if you enable sign-in. It validates the configuration
with Compose and saves it to the gitignored `.env` file with owner-only permissions.
For manual setup, copy `stack.env` to `.env` and fill in your settings. Follow the [Discord registration guide](https://github.com/TheNerdsHub/NerdHub-Discord#run-and-register-commands) to register the commands.

## Compose environment options

Set these variables in the deployment `.env` or pass an environment file to
Compose with `--env-file`.

| Variable | Purpose and default |
|---|---|
| `APP_IMAGE` | Optional override. Defaults to `ghcr.io/thenerdshub/nerdhub-app:latest`. |
| `DISCORD_IMAGE` | Optional override. Defaults to `ghcr.io/thenerdshub/nerdhub-discord:latest`. |
| `MONGO_IMAGE` | Optional override. Defaults to `mongo:latest`. |
| `IMGPROXY_IMAGE` | Optional override. Defaults to `ghcr.io/imgproxy/imgproxy:latest`. |
| `APP_BIND` | Host interface for the app. Defaults to `127.0.0.1`. |
| `APP_PORT` | Host port for the app. Defaults to `9004`. |
| `BACKEND_MONGO_URI` | Required connection string. Use the Compose hostname `mongo`. |
| `MONGO_INITDB_ROOT_USERNAME`, `MONGO_INITDB_ROOT_PASSWORD` | Required MongoDB credentials. Mongo creates this account when initializing an empty volume. |
| `NERDHUB_API_TOKEN` | Required shared secret for app-to-bot API access. |
| `DISCORD_BOT_TOKEN` | Required Discord bot token. |
| `NERDHUB_PUBLIC_URL` | Optional browser-facing NerdHub base URL for Discord links, price alerts and locally saved game artwork. |
| `BACKEND_STEAM_API_KEY` | Steam Web API key for library sync. Optional. |
| `STEAM_STORE_COUNTRY`, `STEAM_STORE_CURRENCY` | Steam Store region and currency. Default to `us` and `USD`. |
| `ITAD_API_KEY` | Optional IsThereAnyDeal API key for US PC offers during price updates. |
| `IGDB_CLIENT_ID`, `IGDB_CLIENT_SECRET` | Twitch application credentials for IGDB matching. Leave both blank to hide IGDB matching actions while keeping the unlinked-games queue. |
| `STEAMGRIDDB_API_KEY` | Optional server-only key for **Edit Game → Artwork → Find Artwork on SteamGridDB**. Set it in the deployment's private `.env` and recreate the app. A blank key hides searches. Previously saved images and manual uploads stay available. |
| `IMGPROXY_URL` | Browser image proxy URL. Defaults to the app's built-in `/images` route. Set it to an empty string for direct image URLs. |
| `OIDC_AUTHORITY`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` | Set all three to enable browser sign-in. Blank enables open access for trusted networks. |
| `OIDC_ADMIN_SUBJECT` | OIDC subject allowed to administer NerdHub. Optional. |
| `OIDC_ADMIN_GROUP` | Exact group name allowed to administer NerdHub. For authentik, use `nerdhub-admins` and include the `groups` claim in the ID token. Optional. |
| `OIDC_PROFILE_SETTINGS_URL` | Optional HTTPS page for **Change Picture** on signed-in profiles. For authentik, use the user settings URL, e.g. `"https://auth.example.org/if/user/#/settings"`. Leave blank to hide the link. |
| `APP_TRUSTED_PROXY` | Address of the reverse proxy whose forwarded headers the app trusts. Optional. |
| `COMMUNITY_CALENDAR_URL`, `COMMUNITY_FILE_SHARE_URL`, `COMMUNITY_KNOWLEDGE_BASE_URL`, `COMMUNITY_BRACKET_MAKER_URL` | Optional home-page links. |

### Image conversion

The app forwards `/images` to the imgproxy service over the Compose network.
The existing app port and HTTPS ingress serve these requests. To add imgproxy to
an existing installation, update the Compose file on the Docker host and run
`docker compose up -d --pull always imgproxy app`.

The service settings are fixed in `docker-compose.yml`.

| Setting | Purpose |
|---|---|
| `IMGPROXY_ALLOWED_SOURCES` | Accepts artwork from Steam's `steamstatic.com` and legacy `steamcdn-a.akamaihd.net` CDN and the IGDB image upload path. |
| `IMGPROXY_ALLOWED_PROCESSING_OPTIONS` | Permits the `format` option used for AVIF. |
| `IMGPROXY_ALLOW_PRIVATE_SOURCE_ADDRESSES` | Disables fetching images from private IP addresses. |
| `IMGPROXY_MAX_REDIRECTS` | Disables redirects when downloading source images. |
| `IMGPROXY_MAX_SRC_FILE_SIZE` | Limits source images to 8 MiB. |
| `IMGPROXY_FORMAT_QUALITY` | Sets output quality to 65 for AVIF. |

## Initial startup

MongoDB must pass its health check before the app starts. The app image runs
`dotnet NerdHub-Backend.dll --readiness-probe` against `/api/Version/ready`.
Discord starts after the app reports ready. Check `docker compose ps` and test a
browser request and a private `/check-health` in Discord. Follow the
[existing deployment steps](#existing-deployment) before reusing a volume.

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
the app can read and delete quotes, delete brackets, edit account mappings, and start updates.
Use **Admin → Accounts** to link Steam and Discord IDs for shared games.
For members who only log quotes, enter a username and Discord ID and leave
Steam ID blank. The bot's API token is independent of OIDC.

Profile images come from an HTTPS `picture` URL in the ID token. For [authentik setup and validation](https://github.com/TheNerdsHub/NerdHub-Backend/blob/main/docs/avatars.md), configure that URL separately from the user settings page. Inline file data is not an image URL. Users should sign out of NerdHub and back in after changing an avatar.

To require sign-in, set `OIDC_AUTHORITY`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET`
together. A partial configuration stops startup. With OIDC enabled, everyone can
browse games and signed-in members can read quotes. Admin access requires either
membership in `OIDC_ADMIN_GROUP` or a subject matching `OIDC_ADMIN_SUBJECT`.
Group membership is captured at sign-in. Group changes take effect for new sessions.

**Upgrading from password-based access** — The previous password and LAN HTTP
settings are ignored. Remove them from your environment file. Configure OIDC before
upgrading if you need restricted access. Re-register Discord commands in their
original scope to remove the retired `/link-steam` command.

## Local Build

Keep the four NerdHub checkouts side by side, with their usual repository names. With Docker Compose and Buildx installed, run setup in a local checkout. The override tags the builds as `nerdhub-app:local` and `nerdhub-discord:local`. A normal stack starts a real Discord client. Use the isolated tests below for development with fixtures.

```sh
./setup.sh --local
docker compose -f docker-compose.yml -f compose.local.yml up -d --build --wait
```

The app defaults to `http://127.0.0.1:9004`. The app container uses secure login cookies in production, so configure HTTPS for browser sign-in. For frontend development, Vite proxies `/api` to the backend on port 5172.

## Existing Deployment

1. Keep the Compose project name, `mongo-data` and `app-keys`. Verify a backup of both `NH-Games` and `NH-Quotes` and check the [game ID prerequisites](https://github.com/TheNerdsHub/NerdHub-Backend#game-identity). The [restore drill](tests/e2e/README.md) exercises disposable data. Test your own recovery separately.
2. Check MongoDB compatibility with your volume before changing major versions. Keep existing credentials.
3. Run `./setup.sh` for configuration changes. Blank answers preserve existing settings. Remove any explicit image overrides from `.env` to return to defaults.
4. If reusing an existing volume without a configuration file, select the existing-volume option in setup and supply its image and credentials. For a specific release, `./setup.sh --release /path/to/release.env` remains optional.
5. Configure `NERDHUB_PUBLIC_URL` for the intended community. For existing OIDC installations, keep the original provider, administrator subject and proxy settings. The callback is `https://your-nerdhub-host/signin-oidc`. Forward the public Host and HTTPS scheme from the configured trusted proxy.
6. Run `docker compose config --quiet`, `docker compose pull app discord` and `docker compose up -d --wait --pull never`. Re-register the bot commands in the original scope when command definitions change. Verify the catalog, sign-in if enabled, the quote archive, game lookups and a private health check. Keep the data and key volumes when replacing containers.

### Profile links and rollback

With OIDC enabled, members can request verification for Steam and Discord. Review these requests in **Admin → Accounts → Review Profile Links**. Sign-in claims supply suggestions only. Display handles stay private until a member shares a platform with everyone signed in to the installation. See [account verification and recovery](https://github.com/TheNerdsHub/NerdHub-Backend/blob/main/docs/account-linking.md).

Before reverting to a version without sharing, follow the recovery guide, pause writers and verify backups. [Profile rollback](maintenance/profile-rollback.js) defaults to a read-only count and can remove visibility flags while retaining handles, ownership records and audit history. The [restore drill](tests/e2e/README.md) checks this procedure.

### Quote archive and optional settings maintenance

The main library shows active quotes across the installation, including older quotes without a server ID. Discord commands search only active quotes in the invoking server. Archived quotes stay out of search, random results and Quote of the Day. The separate **Archived Quotes** view and speaker merges follow the admin policy. Without OIDC, every browser has admin access.

Back up the complete `NH-Quotes` database. Visibility is stored on each quote, while reversible speaker merges are stored in `speaker-aliases`. Existing records require no migration. Use an app version that understands archive visibility when restoring a backup with archived quotes.

The app selects the newest monitoring configuration per server. If older installations have redundant settings, pause writers and make a verified backup first. Run [maintenance/quote-categories.js](maintenance/quote-categories.js) using an authorized `mongosh` connection with `--file`. The default is a dry run. Review its counts. For an intentional cleanup set `NERDHUB_CATEGORY_APPLY=yes` on that invocation only. It archives and checks each superseded configuration in `NH-Quotes.quote-category-archive` before removing it from the active collection, then builds a unique guild index. A second dry run should show zero redundant settings. This procedure leaves quote text and guild assignments untouched.

The app persists its login encryption keys in `app-keys` and update jobs in MongoDB.

Set any of the optional `COMMUNITY_*_URL` variables in `stack.env` to show those home-page links.

Set `NERDHUB_PUBLIC_URL` in your Compose environment to the address members use to open
NerdHub, such as `https://hub.example.org`, without an `/api` suffix. The Discord bot
uses it for `/randomgame`, `/getgame`, `/bracket status` and the public endpoint in
`/check-health`. Requests still use the internal Compose address. With no public URL,
game titles fall back to Steam when available and health checks omit the internal address.
See [Discord command and voice permissions](https://github.com/TheNerdsHub/NerdHub-Discord#commands-and-minimum-permissions)
for channel-level setup.

For IGDB metadata matching in the admin console, set `IGDB_CLIENT_ID` and
`IGDB_CLIENT_SECRET` in your Compose environment using
[Twitch application credentials](https://api-docs.igdb.com/#getting-started).

## Steam Store Prices

The app uses one Steam Store region for both metadata and bulk price requests. Set
`STEAM_STORE_COUNTRY` and `STEAM_STORE_CURRENCY` together. The defaults are `us` and
`USD`. Prices are the Store's regional prices. The app makes no exchange-rate requests.
After deployment, run a price refresh from the Admin page to replace older mixed-currency
records. Until then, older prices are marked unverified and excluded from price ranking.
Price alerts pause delivery after a store region change. Members can review
their targets in **Wishlists → Price Alerts**. Switching currency requires new targets.

### Private Discord price alerts

With OIDC enabled, members can opt in under **Wishlists → Price Alerts** after
verifying their Discord account in **My Profile**. The website keeps the latest
100 matches. The bot sends only new matches to the verified account.
**Send Discord DMs** is off by default. Disconnecting or revoking the link stops
DM delivery. No new slash command or Discord intent is required.

Deploy the matching app and bot with the same `NERDHUB_API_TOKEN`. The bot polls
the internal API once a minute. Keep `NERDHUB_PUBLIC_URL` reachable by members
to include a link to their alerts. Before restoring a database backup to a live
installation, pause the bot and check saved consent, links and outstanding
deliveries. A backup can predate an opt-out or a successful delivery.

## End-to-End Tests

Run `./tests/e2e/run.sh` from this repository to exercise every API operation, Chromium user
flows, and compiled Discord handlers against a disposable stack. See the
[test suite guide](tests/e2e/README.md) for prerequisites, filtered runs, and reports.

## Mobile Catalog Benchmark

Run `./tests/mobile-benchmark/run.sh` to measure the unified app with the mobile catalog
benchmark. The [benchmark guide](tests/mobile-benchmark/README.md) describes the controls,
measurements, and output.

## Publishing and Rollout

**Admin → About** (`/admin?section=about`) shows deployed and published versions for the unified app and
Discord bot. A green check marks **Up to Date** and a red X marks **Update Available**. It checks the GHCR images tagged `latest` and caches published
versions for five minutes. The app reads the deployed Discord version on the
Compose network.

**Publish the verified app and Discord release** runs on pushes to `main` in this repository. Backend, Frontend and Discord can dispatch it after their checks pass. Configure `NERDHUB_RELEASE_TOKEN` with Actions write access to NerdHub-Docker in each source repository for that dispatch. For private checkouts, give NerdHub-Docker a read-only `NERDHUB_CHECKOUT_TOKEN` for all three repos. Grant this workflow repository write access to **both** GHCR packages, including an existing `nerdhub-discord` package, and allow its release job to create tags and releases.

A manual run from the Docker `main` branch accepts `backend_ref`, `frontend_ref` and `discord_ref`. Defaults are `main`. The workflow records the resolved commits and a Central Time version such as `vYYYY.MM.DD.HHMMSS-<run-id>.<attempt>`. The full stack, recovery drill, client contract checks and mobile smoke test must pass. The release job loads both tested archives, verifies both local IDs, test run names and embedded versions before pushing them under the same version. The annotated Git tag and GitHub release asset `release.env` record their registry digests and runtime pins. The promotion workflow updates the two convenience `latest` tags.

For a server rollback, apply the previous release file using the existing deployment steps, check compatibility with your data, and keep your current database pin. You can also recover the previous configuration from `.env.previous` after reviewing intervening changes. To move the convenience tags, run **Promote a tested release pair** with the earlier release tag. A digest-pinned deployment stays on its selected release until its configuration changes.

The standalone `ghcr.io/thenerdshub/nerdhub-backend` and
`ghcr.io/thenerdshub/nerdhub-frontend` packages are deprecated. Migrate existing
deployments to `ghcr.io/thenerdshub/nerdhub-app` using the
[deployment steps](#existing-deployment).
