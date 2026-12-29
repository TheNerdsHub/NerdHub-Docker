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

The regular suite includes `add-game.spec.mjs`, `mod-suggestions.spec.mjs`,
`quote-bulk.spec.mjs` and `discord-alerts.spec.mjs`. The private message checks
replace Discord’s send operation and keep the API, consent checks, claims
and receipts real. They exercise concurrent requests, retries, blocking,
disconnect, revocation and re-verification without contacting Discord.

To run one group while developing:

```sh
./tests/e2e/run.sh api.spec.mjs
./tests/e2e/run.sh browser.spec.mjs
./tests/e2e/run.sh frontend-features.spec.mjs
./tests/e2e/run.sh quote-library.spec.mjs
./tests/e2e/run.sh member-profiles.spec.mjs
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

Twenty synthetic linked titles cover PC and console artwork, screenshots, portrait-only games and missing
images. A separate title simulates an outage on a single-game lookup. Tests check paging, image dimensions,
protected uploads and Steam headers, revision-bound previews, relinking and individual restores. The
`igdb-sample.json` artifact can be opened with the backend checkout’s `docs/artwork-preview.html`.
The overlay mounts the page and its sample read-only, compares the sample to the API response and checks
the offline download for all seven proposed changes and a single selection. If the fixture intentionally
changes, review the generated file before updating `docs/igdb-sample.json` in the backend checkout.
A member submits an IGDB mod, encounters the duplicate warning and triggers an admin suggestion using the parent ID.
The SteamGridDB cases exercise exact Steam IDs, title selection, filtered pages, missing games,
rate limits, retry, image validation, save and restore, public credits and the compiled Discord embed.
The fixture IDs and image paths are synthetic. They cannot measure provider coverage in a real catalog.

## Recovery, performance and release checks

- Run `./tests/setup.sh` to exercise fresh setup, local builds, release updates, custom overrides, cancellation, redaction and rollback in a temporary directory. It calls Compose config without starting containers.
- Run `./tests/release.sh` to check the paired release manifest, including rejection of mismatched build versions, project names and local image IDs. This uses a simulated registry and requires Bash and jq.
- Run `./tests/e2e/run.sh --quote-storage` to inspect raw MongoDB documents after an admin corrects dialogue, undoes an unrelated alias merge and the bot retries the same message. The same drill previews 3,301 shared quotes over 331 pages, replaces one speaker and verifies every stored correction, co-speaker and audit entry. An archived quote and a case mismatch stay untouched. The full suite runs these checks before the outage test.
- Run `./tests/e2e/run.sh --restore-drill` to seed, dump and restore fixture databases between two temporary MongoDB processes with networking disabled outside the container. The drill checks records, archived quote visibility, speaker aliases, indexes, a stored cover and a pending Discord price digest. It compares message nonces, consent, delivery receipts and both sparse indexes after restore. It also exercises the dry run and repeated application of quote configuration cleanup and profile visibility rollback. The rollback check compares the restored handles, account mappings, verification history and unique ownership index. It never connects to a deployment.
- Run `./tests/e2e/run.sh --catalog-benchmark` to compare the first catalog page, the same page without a count, and search across 5,057 titles with 0, 1 and 100 merges. The artifacts include timing samples and MongoDB execution plans. This benchmark runs separately from the regular suite.
- Run `./tests/e2e/run.sh --price-benchmark` to refresh 5,057 fixture records with one worker, simulated Steam and IsThereAnyDeal services, and eight prior offers per generated game. It counts requests, checks write acknowledgements and retries one mismatched currency. Inspect `prices.json` and the before/after memory snapshots. VmHWM is the lifetime peak resident size of the app process in KiB. It includes startup and interactive requests.
- Run `./tests/e2e/run.sh responsive.spec.mjs` to capture the browser sweep and verify actions, widths, keyboard focus, orientation, and simulated zoom. See `layouts/` in the output. The light-theme zoom case uses the CSS viewport and device pixel ratio corresponding to 200% zoom.
- Run `./tests/e2e/run.sh deployment.spec.mjs` to check the bot image in offline startup mode, deliberate version mismatch, recovery, image conversion and readiness. The full run includes these checks and separately stops its own MongoDB instance to test loss of readiness.

For an end-to-end contract check with dependencies installed in both TypeScript checkouts, use a fresh artifact directory. The checker compares real catalog, detail, merged edition, modded party, wishlist and bot responses to both clients.

```sh
E2E_ARTIFACTS=test-results/contracts ./tests/e2e/run.sh api.spec.mjs contracts.spec.mjs
node tests/check-contracts.mjs test-results/contracts/contracts.json
```

**End-to-end tests** in Actions runs the unit tests, isolated stack, contract checks and a one-round mobile smoke test with chosen refs. For private siblings set the Docker repository's `NERDHUB_CHECKOUT_TOKEN` to a token with read access to those repositories.

**Publish the verified app and Discord release** sets `E2E_APP_VERSION` and `E2E_APP_ARCHIVE` for a full run. The runner saves `app.tar.gz`, `discord.tar.gz`, their `.image` ID files and `runtime.env` beside the specified app archive. A filtered run cannot export a release. The publish job checks the tested IDs and runtime pins before recording the two registry digests. See the [rollout guide](../../README.md#publishing-and-rollout).
