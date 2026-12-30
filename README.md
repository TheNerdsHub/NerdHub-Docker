# NerdHub Deployment

[Member guide](https://github.com/TheNerdsHub/NerdHub-Docker/wiki/Member-guide) · [Full feature wiki](https://github.com/TheNerdsHub/NerdHub-Docker/wiki) · [Cross-repository review and measurements](docs/code-review-2026-12-29.md) · [Development notes for agents](AGENTS.md)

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
| `OIDC_IMPORT_AUTHENTIK_AVATAR` | Defaults to `true`. Enable the `goauthentik.io/api` scope on the Authentik provider to import profile uploads at sign-in. Set to `false` to disable import or use a different OIDC provider. |
| `AUTHENTIK_DIRECTORY_TOKEN` | Optional read-only Authentik service account API token for [linking members before their first sign-in](#authentik-member-list). Only the app receives it. |
| `AUTHENTIK_MEMBER_GROUP_ID` | UUID of the Authentik group whose active direct members should appear in **Link Profiles**. Required with the directory token. |
| `AUTHENTIK_SUBJECT_MODE` | Match the NerdHub OIDC provider’s subject mode. Blank uses `hashed_user_id`. Also supports `user_id` and `user_uuid`. |
| `APP_TRUSTED_PROXY` | Address of the reverse proxy whose forwarded headers the app trusts. Optional. |
| `COMMUNITY_CALENDAR_URL`, `COMMUNITY_FILE_SHARE_URL`, `COMMUNITY_KNOWLEDGE_BASE_URL` | Optional home-page links. |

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

NerdHub uses an HTTPS `picture` claim or can import uploads directly from Authentik at sign-in. Users should sign out of NerdHub and back in after changing an avatar. See the [Authentik avatar setup](https://github.com/TheNerdsHub/NerdHub-Backend/blob/main/docs/avatars.md).

To require sign-in, set `OIDC_AUTHORITY`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET`
together. A partial configuration stops startup. With OIDC enabled, everyone can
browse games and signed-in members can read quotes. Admin access requires either
membership in `OIDC_ADMIN_GROUP` or a subject matching `OIDC_ADMIN_SUBJECT`.
Group membership is captured at sign-in. Group changes take effect for new sessions.

**Upgrading from password-based access** — The previous password and LAN HTTP
settings are ignored. Remove them from your environment file. Configure OIDC before
upgrading if you need restricted access. Re-register Discord commands in their
original scope to remove the retired `/link-steam` command.

### Authentik member list

With OIDC enabled, a single signed-in administrator can link existing Steam and
Discord mappings to people who have signed in to NerdHub, including themselves.
Use **Admin → Accounts → Link Profiles**. To include people before their first
sign-in, configure the optional Authentik directory.

1. Create a dedicated [Authentik service account and API token](https://docs.goauthentik.io/users-sources/user/account-types/service-accounts/#create-an-api-token).
   Choose the service account in **User** and **API Token** in **Intent**. The token
   identifies the account. Assign it a [role](https://docs.goauthentik.io/users-sources/access-control/permissions)
   with **Can view user** on the intended people. An existing global grant covers
   all users. If using narrower object permissions, extend those as new people join.
   No administrative role or write permission is needed.
   The app calls `/api/v3/core/users/` on the HTTPS origin of `OIDC_AUTHORITY`.
2. In the deployment’s private `.env`, set `AUTHENTIK_DIRECTORY_TOKEN` to that API token.
   Keep `OIDC_CLIENT_SECRET` separate. Set `AUTHENTIK_MEMBER_GROUP_ID` to the member
   group’s UUID. Membership here grants no admin access. Keep `OIDC_ADMIN_GROUP`
   for administrators only.
3. Match `AUTHENTIK_SUBJECT_MODE` to the NerdHub provider’s subject mode in
   Authentik so each link applies to the same identity the member uses to sign in.
   For unsupported modes, leave all three directory settings blank and use the sign-in list.
4. Run `docker compose config --quiet`, then `docker compose up -d --no-deps app`.
   Open [Link Profiles](https://github.com/TheNerdsHub/NerdHub-Docker/wiki/Link-member-accounts)
   and check the selected accounts before saving. The directory lists active
   people who belong directly to the selected group. Membership through a
   nested group alone does not qualify.

#### Check a missing Authentik member

[Only my account appears](https://github.com/TheNerdsHub/NerdHub-Docker/wiki/Link-member-accounts#only-my-account-appears) covers the common causes. If the reader already has access to several active direct members, use the [read-only check](maintenance/check-authentik.py) from the Compose directory on the deployment host. It needs Python 3 and access to Docker. The app can stay running.

```sh
python3 -I maintenance/check-authentik.py
```

Optionally append `--reader` followed by the expected service account username and `--group-id` followed by the UUID copied from the intended member group in Authentik. Never pass the token as an argument. The check compares the running app with the effective Compose settings, then queries the same HTTPS authority from the host. It reports only counts, match results and diagnostic messages. Host DNS and certificate trust can differ from the container’s.

- **Settings differ** — Check shell and Compose overrides. After updating the private `.env`, recreate the app with `docker compose up -d --no-deps --force-recreate app`.
- **Only the group-only query finds more active direct members** — Check the Authentik version and whether a proxy combines or drops repeated `type` parameters.
- **Both queries find at most one active direct member** — Verify the group UUID and the reader’s effective permissions. After correcting membership or a grant, choose **Refresh** in **Link Profiles**.
- **Both queries find several active direct members** — Check which deployment serves the browser. Compare the list after **Refresh**. A reserved account locks the selector to the current owner.

## Local Build

Keep the four NerdHub checkouts side by side, with their usual repository names. With Docker Compose and Buildx installed, run setup in a local checkout. The override tags the builds as `nerdhub-app:local` and `nerdhub-discord:local`. A normal stack starts a real Discord client. Use the isolated tests below for development with fixtures.

```sh
./setup.sh --local
docker compose -f docker-compose.yml -f compose.local.yml up -d --build --wait
```

The app defaults to `http://127.0.0.1:9004`. The app container uses secure login cookies in production, so configure HTTPS for browser sign-in. For frontend development, Vite proxies `/api` to the backend on port 5172.

## Existing Deployment

**Check saved predictions before upgrading.** For sites that have used sign-in, read the
[bracket upgrade and rollback guide](https://github.com/TheNerdsHub/NerdHub-Docker/wiki/Operations-and-recovery#check-saved-bracket-picks)
and the matching Backend checkout’s `docs/bracket-identity.md`. Run the
[read-only inventory](maintenance/bracket-identity.js) with an authorized `mongosh`
connection. Stop all old writers before enabling new ones, including on a site with zero
legacy sheets. If older picks exist, confirm the exact historical issuer for all sheets
before applying any conversion. When the original provider is uncertain, preserve the
records. Those boards keep their standings and pause signed-in picks.

1. Keep the Compose project name, `mongo-data` and `app-keys`. Verify a backup of both `NH-Games` and `NH-Quotes` and check the [game ID prerequisites](https://github.com/TheNerdsHub/NerdHub-Backend#game-identity). The [restore drill](tests/e2e/README.md) exercises disposable data. Test your own recovery separately.
2. Check MongoDB compatibility with your volume before changing major versions. Keep existing credentials.
3. Run `./setup.sh` for configuration changes. Blank answers preserve existing settings. Remove any explicit image overrides from `.env` to return to defaults.
4. If reusing an existing volume without a configuration file, select the existing-volume option in setup and supply its image and credentials. For a specific release, `./setup.sh --release /path/to/release.env` remains optional.
5. Configure `NERDHUB_PUBLIC_URL` for the intended community. For existing OIDC installations, keep the original provider, administrator subject and proxy settings. The callback is `https://your-nerdhub-host/signin-oidc`. Forward the public Host and HTTPS scheme from the configured trusted proxy.
6. Run `docker compose config --quiet`, `docker compose pull app discord` and `docker compose up -d --wait --pull never`. Re-register the bot commands in the original scope when command definitions change. Verify the catalog, sign-in if enabled, the quote archive, game lookups and a private health check. Keep the data and key volumes when replacing containers.

### Profile links and rollback

With OIDC enabled, one administrator can [link profiles directly](#authentik-member-list)
or approve requests, including their own, in **Admin → Accounts → Review Profile Links**.
No verification code is needed. Display handles stay private until a member shares a
platform with everyone signed in to the installation. See [account linking and recovery](https://github.com/TheNerdsHub/NerdHub-Backend/blob/main/docs/account-linking.md).

Before reverting to a version without sharing, follow the recovery guide, pause writers and verify backups. [Profile rollback](maintenance/profile-rollback.js) defaults to a read-only count and can remove visibility flags while retaining handles, ownership records and audit history. The [restore drill](tests/e2e/README.md) checks this procedure.

### Quote archive and optional settings maintenance

The main library shows active quotes across the installation, including older quotes without a server ID. Discord commands search only active quotes in the invoking server. Archived quotes stay out of search, random results and Quote of the Day. Signed-in members can read **Archived Quotes**. The button asks for confirmation before opening the archive. Only admins can edit, archive, restore or merge speakers. Without OIDC, every browser has admin access. Keep the API’s `no-store` responses out of shared caches.

Admins can use **Edit Quotes → Manage Speaker Groups** to organize the Person view while keeping each speaker’s credit. Back up the complete `NH-Quotes` database. Visibility is stored on each quote. Reversible merges and speaker groups share a revision in `speaker-aliases`. Existing records require no migration. Use an app version that understands archive visibility and speaker groups when restoring a backup.

The app selects the newest monitoring configuration per server. If older installations have redundant settings, pause writers and make a verified backup first. Run [maintenance/quote-categories.js](maintenance/quote-categories.js) using an authorized `mongosh` connection with `--file`. The default is a dry run. Review its counts. For an intentional cleanup set `NERDHUB_CATEGORY_APPLY=yes` on that invocation only. It archives and checks each superseded configuration in `NH-Quotes.quote-category-archive` before removing it from the active collection, then builds a unique guild index. A second dry run should show zero redundant settings. This procedure leaves quote text and guild assignments untouched.

The app persists its login encryption keys in `app-keys` and update jobs in MongoDB.

Set optional `COMMUNITY_*_URL` variables in the deployment `.env` to show those home-page links. Signed-in members also see the shared Member Guide.

Set `NERDHUB_PUBLIC_URL` in your Compose environment to the address members use to open
NerdHub, such as `https://hub.example.org`, without an `/api` suffix. The Discord bot
uses it for `/randomgame`, `/getgame`, `/bracket status` and the public endpoint in
`/check-health`. Requests still use the internal Compose address. Leave this optional value blank to use Steam links where available and omit the public health address. A configured base must use HTTP or HTTPS with no credentials, query or fragment.
See [Discord command and voice permissions](https://github.com/TheNerdsHub/NerdHub-Discord#commands-and-minimum-permissions)
for channel-level setup.

For IGDB metadata matching in the admin console, set `IGDB_CLIENT_ID` and
`IGDB_CLIENT_SECRET` in your Compose environment using
[Twitch application credentials](https://api-docs.igdb.com/#getting-started).
Existing installations can reuse these credentials. Back up the registry before upgrading
and update app replicas together. The first start adds platform icon and grouping defaults
to recognized entries. For existing libraries open **Admin → Platforms & Stores**.
Run **Match Steam Games to IGDB** and [review uncertain matches](https://github.com/TheNerdsHub/NerdHub-Docker/wiki/Steam-and-IGDB).
Then select **All IGDB matches** and choose **Refresh Platform & Storefront Availability**.
Future Steam imports can queue matching with the same credentials.
This preserves manual links and hidden sellers. The [administration guide](https://github.com/TheNerdsHub/NerdHub-Docker/wiki/Platforms-and-stores)
covers scheduling and review.

## Steam Store Prices

The app uses one Steam Store region for both metadata and bulk price requests. Set
`STEAM_STORE_COUNTRY` and `STEAM_STORE_CURRENCY` together. The defaults are `us` and
`USD`. Prices are the Store's regional prices. The app makes no exchange-rate requests.
After deployment, run a price refresh from the Admin page to replace older mixed-currency
records. Until then, older prices are marked unverified and excluded from price ranking.
Price alerts pause delivery after a store region change. Members can review
their targets in **Wishlists → Price Alerts**. Switching currency requires new targets.

### Private Discord price alerts

With OIDC enabled, members with a linked Discord account can opt in under
**Wishlists → Price Alerts**. The website keeps the latest 100 matches.
The bot sends only new matches to the linked account.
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
[test suite guide](tests/e2e/README.md) for prerequisites, filtered runs and reports.
Use `./tests/e2e/run.sh --member-benchmark` to measure party filters, grouped quote
searches and saving one price target against large disposable collections.

## Mobile Catalog Benchmark

Run `./tests/mobile-benchmark/run.sh` to measure the unified app with the mobile catalog
benchmark. The [benchmark guide](tests/mobile-benchmark/README.md) describes the controls,
measurements, and output.

## Publishing and Rollout

**Admin → About** (`/admin?section=about`) shows deployed and published versions for the unified app and
Discord bot. A green check marks **Up to Date** and a red X marks **Update Available**. It checks the GHCR images tagged `latest` and caches published
versions for five minutes. The app reads the deployed Discord version on the
Compose network.

**Publish the verified app and Discord release** runs on pushes to `main` in this repository. Backend, Frontend and Discord can dispatch it after their checks pass on a main-branch push. Each pins its own tested commit. The other source repositories default to `main`. Configure `NERDHUB_RELEASE_TOKEN` with Actions write access to NerdHub-Docker in each source repository for that dispatch. For private checkouts, give NerdHub-Docker a read-only `NERDHUB_CHECKOUT_TOKEN` for all three repos. Grant this workflow repository write access to **both** GHCR packages, including an existing `nerdhub-discord` package, and allow its release job to create tags and releases.

**Coordinate the first release of these changes.** The new test suite expects the matching app and bot contracts. Run **End-to-end tests** from the updated Docker revision with all three proposed source commits. Make sure the Docker publisher accepts `require_current` before turning on the new source dispatches. For this transition, hold automatic publication while merging the coordinated changes if needed. Confirm the first published pair records all three intended revisions and the correct Docker commit.

Automatic releases queue behind one another. Just before publishing, the workflow checks all four tested commits against their current `main` branches. If a branch has moved, it skips the release and promotion. A lookup failure stops the workflow. For an intentional release of earlier revisions, use the manual workflow and leave `require_current` unchecked.

A manual run from the Docker `main` branch accepts `backend_ref`, `frontend_ref` and `discord_ref`. Defaults are `main`. The workflow records the resolved commits and a Central Time version such as `vYYYY.MM.DD.HHMMSS-<run-id>.<attempt>`. The full stack, recovery drill, client contract checks, fixture IGDB checks, platform upgrade and mobile smoke test must pass. Only the full test run can export release images. The release job loads both tested archives, verifies both local IDs, test run names and embedded versions before pushing them under the same version. The annotated Git tag and GitHub release asset `release.env` record their registry digests and runtime pins. The promotion workflow updates the two convenience `latest` tags.

For a server rollback, apply the previous release file using the existing deployment steps, check compatibility with your data, and keep your current database pin. You can also recover the previous configuration from `.env.previous` after reviewing intervening changes. To move the convenience tags, run **Promote a tested release pair** with the earlier release tag. A digest-pinned deployment stays on its selected release until its configuration changes.

The standalone `ghcr.io/thenerdshub/nerdhub-backend` and
`ghcr.io/thenerdshub/nerdhub-frontend` packages are deprecated. Migrate existing
deployments to `ghcr.io/thenerdshub/nerdhub-app` using the
[deployment steps](#existing-deployment).

### VM-specific helper

[nerdhub-app-action](maintenance/nerdhub-app-action) assumes the original VM checkout,
Compose project and loopback port. Its installed copy at
`/usr/local/sbin/nerdhub-app-action` is separate from the checkout. Review and
update that copy before relying on the new preflight. The `status` action only
checks readiness.

Use `deploy` there only when the app publishes `127.0.0.1:9004` to port 8080,
both app and bot track the default `latest` images
and the server already uses global Discord commands. Set
`DISCORD_COMMAND_SCOPE=global` in that VM’s `.env`, leave `DISCORD_GUILD_ID`
unset and avoid shell overrides for scope, images, app port or bind address. The helper checks the
effective Compose settings before and after updating the checkout and rejects
mismatched releases before replacing services. Use the regular Compose procedure
for pinned images or server-specific command registration. The scope setting
applies only to this helper.
