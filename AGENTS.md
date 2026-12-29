# NerdHub Docker

This checkout owns Compose, the unified app build, deployment helpers, release workflows, browser tests and the [shared feature wiki](https://github.com/TheNerdsHub/NerdHub-Docker/wiki). See [README](README.md) before changing install or upgrade behavior.

## Stack

- `Dockerfile.app` builds the Node 26 SvelteKit frontend and publishes it with the .NET 10 API. `docker-compose.yml` runs `app`, `discord`, `mongo` and `imgproxy`. The host entry point defaults to `127.0.0.1:9004`. The bot reaches the app at `http://app:8080`.
- Local builds expect sibling checkouts named `NerdHub-Backend`, `NerdHub-Frontend` and `NerdHub-Discord`. See `compose.local.yml` for build contexts.
- Keep `setup.sh`, `stack.env`, Compose defaults, docs and setup tests aligned. Keep the generated `.env`, exports, keys and database contents out of commits and test artifacts.

## Validate changes

- Run `./tests/setup.sh`, `./tests/release.sh` and `./tests/vm-release.sh` for configuration and release changes. Check shell syntax using the interpreter in each script's shebang.
- Run `E2E_ARTIFACTS="$PWD/test-results/full" ./tests/e2e/run.sh` with Docker Compose, then `node tests/check-contracts.mjs test-results/full/contracts.json` with Node 26 and the frontend dependencies installed. The suite uses an isolated network, disposable database and synthetic accounts.
- For [wiki changes](tests/e2e/README.md), compare a local wiki checkout to the test run with `node tests/check-wiki.mjs ../NerdHub-Docker.wiki test-results/full/openapi.json`.
- Use separate artifact directories for `--igdb`, `--platform-upgrade`, `--restore-drill`, `--catalog-benchmark`, `--member-benchmark` and `--price-benchmark`. See the README for mobile checks. Keep release archive export confined to the full run.
- Exercise maintenance scripts on disposable data. Deployment, registry publication and Discord command registration affect real services. Test their behavior with fixtures or mocks. Coordinate API and client changes across checkouts before triggering a release.
