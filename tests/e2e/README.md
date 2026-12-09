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
with signed fixture tokens. The Discord tests run the compiled command and quote handlers
against the real NerdHub API with simulated Discord interactions. The API sends HTTPS
requests with its usual Steam paths and parameters to a local fixture server. These checks
cover NerdHub's behavior at the integration boundaries. Live provider behavior still
requires staging credentials.

To run one group while developing:

```sh
./tests/e2e/run.sh api.spec.mjs
./tests/e2e/run.sh browser.spec.mjs
./tests/e2e/run.sh frontend-features.spec.mjs
./tests/e2e/run.sh discord.spec.mjs
./tests/e2e/run.sh --grep 'regional|currency|pricing'
```

A filtered invocation skips the separate MongoDB outage stage. Failures return a nonzero
exit code and print recent container logs. The runner removes its own containers, volumes,
and tagged images when it exits. It leaves JUnit reports, failure screenshots, and
Playwright traces under `test-results/<run-id>/`. Set `E2E_ARTIFACTS` to use a different
directory. You can open a trace with Playwright's `show-trace` command.

Run **End-to-end tests** from the GitHub Actions tab to run both apps' unit tests and the
isolated stack for chosen refs without publishing. The expanded frontend scenarios include
mobile navigation, owner deep links, quote facets, sign-out, and admin jobs.

**Publish unified app image** exports the exact app image used by a successful
full run, including the outage check. The publish job loads that archive and verifies
the image ID before pushing the versioned image and updating `latest` by digest.
For private sibling repositories, set the `NERDHUB_CHECKOUT_TOKEN` Actions secret to a
token with read access to those repositories.
