# Mobile catalog benchmark

Run from NerdHub-Docker with Docker Compose and Buildx.

```sh
./tests/mobile-benchmark/run.sh
```

The Backend and Frontend checkouts default to sibling directories. Override them with
`E2E_BACKEND_CONTEXT` and `E2E_FRONTEND_CONTEXT`. The benchmark builds the unified app
image and runs it with a deterministic 297-game MongoDB fixture on an isolated network.
A test proxy supplies the fixture artwork and forwards the app responses from ASP.NET.
The default is nine measured rounds. Set `BENCH_RUNS=1` for a smoke run or
`E2E_ARTIFACTS` to choose the report directory.

## Measurements

The runner uses Chromium with an emulated Pixel 7, touch input, 4× CPU throttling,
100 ms network latency, 1.6 Mbps download, and 750 kbps upload. The app gets one
untimed warm-up. Each catalog journey and direct link starts in a fresh browser context.

The measured journey opens the catalog, searches for the same 80 matching games,
scrolls to the same result, taps it, and uses browser Back. The runner checks game IDs,
detail content, the restored search, and scroll position. The paint measurements use
browser timestamps and animation frames. Time to restore scroll is recorded when
the viewport returns within 32 pixels of its starting position. The direct game-link
measurement also waits for its cover image to decode. The in-page Back link is checked
separately from timed browser Back.

`summary.md` shows median and p90 timings. `samples.json` contains the samples and
API resource timings. The output also includes mobile screenshots from the first round.
