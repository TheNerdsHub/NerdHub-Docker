# NerdHub end-to-end tests

Run from the NerdHub-Docker repository with Docker Compose and Buildx available:

```sh
./tests/e2e/run.sh
```

Keep the Backend, Frontend, and Discord checkouts beside NerdHub-Docker, or set
`E2E_BACKEND_CONTEXT`, `E2E_FRONTEND_CONTEXT`, and `E2E_DISCORD_CONTEXT` to their paths.
The runner builds the checked-out code and uses a unique Compose project, fresh volumes,
and an internal network. It does not read `stack.env`, start a live Discord connection, or
use your Steam or OIDC credentials. The first run downloads the MongoDB and Playwright
images and resolves build dependencies.

The suite checks all operations in the app's live OpenAPI document. Adding an operation
without a corresponding HTTP assertion fails the coverage check. Separate assertions
cover the development docs, static assets, SPA and API fallbacks, and the API-only
production root. Scenarios include authenticated member, admin, and bot calls, rejected
credentials and missing CSRF protection, data changes, paging, regional pricing and
currency regressions, job progress and deduplication, and MongoDB readiness during an outage.

The browser runs the SvelteKit production build and completes the OIDC authorization code flow
with signed fixture tokens. The Discord tests run the compiled command, price alert and quote handlers
against the real NerdHub API with simulated Discord interactions. The API sends HTTPS
requests with its usual Steam paths and parameters to a local fixture server. These checks
cover NerdHub's behavior at the integration boundaries. Live provider behavior still
requires staging credentials.

The local Authentik directory spans two pages. `profile-assignments.spec.mjs`
links a member before first sign-in via a Steam alt, checks the full group on
login, reopens the primary with **Check Profile Links** after adding and removing
an alt, and reviews a batch on a phone-sized screen. A second browser tab attaches
an alt to a Steam-only primary during review and checks that the old preview is
rejected. `api.spec.mjs` removes a user from the fixture directory between
preview and save. `member-profiles.spec.mjs` covers optional member requests and an
administrator approving their own links. None of the tests need a real token.

The regular suite includes `add-game.spec.mjs`, `mod-suggestions.spec.mjs`,
`quote-bulk.spec.mjs` and `discord-alerts.spec.mjs`. The private message checks
replace Discord’s send operation and keep the API, consent checks, claims
and receipts real. They exercise concurrent requests, retries, blocking,
disconnect, revocation and re-verification without contacting Discord.

To run one group while developing:

```sh
./tests/e2e/run.sh api.spec.mjs
./tests/e2e/run.sh acquisition-stores.spec.mjs catalog-availability.spec.mjs editor.spec.mjs availability-jobs.spec.mjs platforms.spec.mjs
./tests/e2e/run.sh profile-assignments.spec.mjs member-profiles.spec.mjs
./tests/e2e/run.sh browser.spec.mjs
./tests/e2e/run.sh frontend-features.spec.mjs
./tests/e2e/run.sh quote-library.spec.mjs
./tests/e2e/run.sh member-profiles.spec.mjs
./tests/e2e/run.sh privacy.spec.mjs bracket-identity.spec.mjs wishlist-identities.spec.mjs
./tests/e2e/run.sh discord.spec.mjs
./tests/e2e/run.sh --grep 'regional|currency|pricing'
```

To repeat the browser checks on another engine, select one engine per run. Each
run gets fresh data and separate screenshots. The browser uses the local Compose
alias `app.nerdhub.test` so WebKit can keep a session on the fixture site.

```sh
./tests/e2e/run.sh --browser firefox browser.spec.mjs frontend-features.spec.mjs responsive.spec.mjs sveltekit.spec.mjs
./tests/e2e/run.sh --browser webkit browser.spec.mjs frontend-features.spec.mjs responsive.spec.mjs sveltekit.spec.mjs
```

A filtered invocation skips the separate MongoDB outage stage. Failures return a nonzero
exit code and print recent container logs. The runner removes its own containers, volumes,
and tagged images when it exits. It leaves JUnit reports, failure screenshots, and
Playwright traces under `test-results/<run-id>/`. Set `E2E_ARTIFACTS` to use a different
directory. You can open a trace with Playwright's `show-trace` command.

## Platform registry upgrades

Run `./tests/e2e/run.sh --platform-upgrade` as a separate check. It builds the
app and uses the pinned MongoDB image with a project-specific volume and an
internal network. To reuse an image from a previous CI stage, set
`E2E_PLATFORM_APP_IMAGE` to the tested app image tag. Optionally set
`E2E_PLATFORM_PREVIOUS_IMAGE` to an older release that predates the registry.
The runner starts that release on the seeded data before replacing it.

The fixture starts with 5,000 legacy imports and a profile with all six original
handles. It verifies a single projected startup scan, removes the EGS alias
through the admin API, recreates MongoDB and the app, and rescans a CSV with
duplicate rows. It also tests recovery of a saved revision missing its collection
marker. The checks compare game and profile collection hashes throughout.
A second fresh database tests saving an empty list, replacing both containers
and scanning without bringing back the starter entries.

`platform-upgrade.log` records startup scan counts, stored observations, time
to container readiness, process memory at readiness and admin request duration.
Only correctness checks affect the exit status. Timings depend on the host.

## Isolated IGDB and SteamGridDB artwork

Run `./tests/e2e/run.sh --igdb` for Chromium. Append `--browser webkit` or `--browser firefox` to run the same checks in WebKit or Firefox.
This overlay enables IGDB and SteamGridDB with fixture credentials and local TLS aliases for Twitch,
IGDB, SteamGridDB and their image hosts. The standard suite keeps both providers disabled.
Both use the internal Compose network.

The isolated Steam directory exercises exact App ID matches, repeated regional products,
competing editions, duplicate IGDB IDs and games without a confirmed product. A synthetic
PEAK example verifies platform filters, Discord lookup and the preservation of pricing,
artwork, manual links and owner activity. New library, admin and Playnite imports match
in the background. A merged pending app still accepts its Steam details. A provider
product change preserves the last good discovery and opens a review until recovery.
The wiki uses `steam-igdb-peak.png`, `steam-igdb-report.png`, `steam-igdb-review.png`
and `steam-igdb-preview.png` from this suite.

The same provider tests exact product links, platform evidence, review of related editions
and all three refresh scopes. A corrected URL and a hidden seller survive the next refresh.
When two products compete for a store, an administrator chooses one in the editor and the
worker checks that the warning clears. A native Steam app keeps its fixed product page.
The admin guide uses `availability-overrides.png` and `availability-review.png` from this
run. The card, detail, filters, editions, platform settings and editor examples come from
the regular suite. All of them use synthetic data.

Twenty synthetic linked titles cover PC and console artwork, screenshots, portrait-only games and missing
images. A separate title simulates an outage on a single-game lookup. Tests check paging, image dimensions,
protected uploads and Steam headers, revision-bound previews, relinking and individual restores. The
`igdb-sample.json` artifact can be opened with the backend checkout’s `docs/artwork-preview.html`.
The overlay mounts the page and its sample read-only, compares the sample to the API response and checks
the offline download for all seven proposed changes and a single selection. If the fixture intentionally
changes, review the generated file before updating `docs/igdb-sample.json` in the backend checkout.
A member submits an IGDB mod, encounters the duplicate warning and triggers an admin suggestion using the parent ID.
The SteamGridDB cases exercise exact Steam IDs, title selection, PEAK Hero fallback and resizing,
separate grid and Hero links, filtered pages, missing games,
rate limits, retry, image validation, save and restore, public credits and the compiled Discord embed.
The artwork and provider replies are synthetic. They cannot measure provider coverage in a real catalog.

## Recovery, performance and release checks

- Run `./tests/setup.sh` to exercise fresh setup, local builds, release updates, custom overrides, cancellation, redaction and rollback in a temporary directory. It calls Compose config without starting containers.
- Run `./tests/release.sh` to check the paired release manifest, including rejection of mismatched build versions, project names and local image IDs. This uses a simulated registry and requires Bash and jq.
- Run `./tests/vm-release.sh` to exercise the VM-only helper. It uses a synthetic Compose file environment and mocks the checkout, image pulls, service replacement, readiness and Discord registration.
- Run `./tests/e2e/run.sh --quote-storage` to inspect raw MongoDB documents after an admin corrects dialogue, undoes an unrelated alias merge and the bot retries the same message. It also loads 3,302 shared conversations in one compressed browser response, checks both speaker groups and revalidates the collapsed library before and after a bulk change. The same drill previews 3,301 shared quotes over 331 pages, replaces one speaker and verifies every stored correction, co-speaker and audit entry. An archived quote and a case mismatch stay untouched. The full suite runs these checks before the outage test.
- Run `./tests/e2e/run.sh --restore-drill` to seed, dump and restore fixture databases between two temporary MongoDB processes with networking disabled outside the container. The drill checks records, archived quote visibility, speaker aliases, indexes, a stored cover and a pending Discord price digest. It compares message nonces, consent, delivery receipts and both sparse indexes after restore. It also exercises the dry run and repeated application of quote configuration cleanup and profile visibility rollback. The rollback check compares the restored handles, account mappings, verification history and unique ownership index. The bracket drill also checks a missing issuer, dry run, conflicting target, interrupted migration, unchanged browser picks and a repeated conversion. It never connects to a deployment.
- Run `./tests/e2e/run.sh --catalog-benchmark` to compare the first catalog page, the same page without a count, search, and the combined platform, seller and ownership filters across 5,057 titles with 0, 1 and 100 merges. The artifacts include timing samples and MongoDB execution plans. This benchmark runs separately from the regular suite.
- Run `./tests/e2e/run.sh --member-benchmark` for an authenticated session with 5,000 additional reviewed titles, 15,000 conversations yielding 45,000 speaker placements and 50 wishlists with 2,000 games each. The fixture checks the first two pages of a party filter and grouped search, then saves a single target and checks that the inbox holds one alert. After at least 12 warm-up rounds and nine seconds, it records 21 samples per action in `member-benchmark.json`. Times include the local HTTP round trip and JSON parsing. Compare the same fixture and hardware with other heavy jobs idle. Only correctness affects pass or fail.
- Run `./tests/e2e/run.sh --price-benchmark` to refresh 5,057 fixture records with one worker, simulated Steam and IsThereAnyDeal services, and eight prior offers per generated game. It counts requests, checks write acknowledgements and retries one mismatched currency. Inspect `prices.json` and the before/after memory snapshots. VmHWM is the lifetime peak resident size of the app process in KiB. It includes startup and interactive requests.
- Run `./tests/e2e/run.sh responsive.spec.mjs` to capture the browser sweep and verify actions, widths, keyboard focus, orientation, and simulated zoom. See `layouts/` in the output. The light-theme zoom case uses the CSS viewport and device pixel ratio corresponding to 200% zoom.
- Run `./tests/e2e/run.sh deployment.spec.mjs` to check the bot image in offline startup mode, deliberate version mismatch, recovery, image conversion and readiness. The full run includes these checks and separately stops its own MongoDB instance to test loss of readiness.

For an end-to-end contract check with dependencies installed in both TypeScript checkouts, use a fresh artifact directory. The checker compares real catalog, detail, merged edition, modded party, wishlist and bot responses to both clients.

```sh
E2E_ARTIFACTS=test-results/contracts ./tests/e2e/run.sh api.spec.mjs contracts.spec.mjs
node tests/check-contracts.mjs test-results/contracts/contracts.json
```

To check the [feature wiki](https://github.com/TheNerdsHub/NerdHub-Docker/wiki) against the same build, run the following from the Docker checkout. Clone the wiki once or supply an existing wiki checkout with your edits.

```sh
git clone https://github.com/TheNerdsHub/NerdHub-Docker.wiki.git ../NerdHub-Docker.wiki
node tests/check-wiki.mjs ../NerdHub-Docker.wiki test-results/contracts/openapi.json
```

The checker reads local files only. It checks the home page and sidebar, wiki links, images and alt text, repository paths, SvelteKit routes, slash commands and the API reference. Method permissions come from the backend’s endpoint tests. It recognizes the wiki’s current Markdown tables, inline links and paths in code spans. Verify external sites and the rendered layout separately. Use the same `E2E_*_CONTEXT` checkout paths as the test run.

**End-to-end tests** in Actions runs the unit tests, isolated stack, contract checks, IGDB fixture, platform upgrade and a one-round mobile smoke test with chosen refs. It keeps artifacts in separate subdirectories of `test-results/ci/`. For private siblings set the Docker repository's `NERDHUB_CHECKOUT_TOKEN` to a token with read access to those repositories.

**Publish the verified app and Discord release** sets `E2E_APP_VERSION` and `E2E_APP_ARCHIVE` for a full run. The runner saves `app.tar.gz`, `discord.tar.gz`, their `.image` ID files and `runtime.env` beside the specified app archive. A filtered run cannot export a release. The publish job checks the tested IDs and runtime pins before recording the two registry digests. See the [rollout guide](../../README.md#publishing-and-rollout).
