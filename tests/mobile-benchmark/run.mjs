import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';
import { chromium, devices } from '@playwright/test';

const site = 'http://benchmark-site:8080';
const device = 'Pixel 7';
const mobile = devices[device];
const profile = { cpu: 4, latencyMs: 100, downloadKbps: 1600, uploadKbps: 750 };
const rounds = Number(process.env.BENCH_RUNS ?? 9);
const search = 'Benchmark Action';
const artifactDir = '/artifacts';
assert.ok(Number.isInteger(rounds) && rounds >= 1 && rounds <= 50, 'BENCH_RUNS must be an integer from 1 through 50');

function catalogUrl(value = '') {
  return new URL(`/api/catalog?${new URLSearchParams({
    page: '1', includeTotal: 'true', search: value, sort: 'owners', descending: 'true',
    hideNoPrice: 'true', onlyOnSale: 'false', multiOwner: 'false',
  })}`, site);
}

async function json(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  assert.ok(response.ok, `${url} returned ${response.status}`);
  return response.json();
}

async function backendData() {
  for (let attempt = 0; ; attempt++) {
    try {
      await json(`${site}/api/Version/ready`);
      break;
    } catch (error) {
      if (attempt === 29) throw error;
      await sleep(1000);
    }
  }

  const initial = await json(catalogUrl());
  const filtered = await json(catalogUrl(search));
  assert.equal(initial.unfilteredTotal, 297);
  assert.equal(initial.total, 297);
  assert.equal(filtered.unfilteredTotal, 297);
  assert.equal(filtered.total, 80);
  const first = initial.items.find(game => game.appid);
  const target = filtered.items[14];
  assert.equal(first?.appid, 3000, 'Initial ownership order changed');
  assert.equal(target?.appid, 3084, 'Search result order changed');
  const detail = await json(`${site}/api/Games/${target.appid}`);
  assert.equal(detail.name, target.name);
  for (const game of [first, target, detail]) {
    assert.equal(game.ownerCount, 2, 'Guest cards and details must retain aggregate counts');
    assert.doesNotMatch(JSON.stringify(game), /ownedBy|manualOwner|ownerLinks|ownerPlatforms|playtimeByUser|76561198/i);
  }
  const directory = await fetch(`${site}/api/catalog/owners`, { signal: AbortSignal.timeout(10_000) });
  assert.equal(directory.status, 401, 'Owner directory requires membership');
  await directory.body?.cancel();
  await json(`${site}/api/catalog/filters`);
  return {
    first: { appid: first.appid, name: first.name },
    target: { appid: target.appid, name: target.name },
    filteredAppIds: filtered.items.map(game => game.appid),
    initialAppIds: initial.items.map(game => game.appid ?? game.id),
    gamesInDatabase: initial.unfilteredTotal,
    filteredTotal: filtered.total,
  };
}

async function mobileContext(browser) {
  const context = await browser.newContext({ ...mobile, reducedMotion: 'reduce', timezoneId: 'UTC' });
  await context.addInitScript(() => {
    window.benchmark = { lcpMs: null };
    if (PerformanceObserver.supportedEntryTypes.includes('largest-contentful-paint')) {
      new PerformanceObserver(list => {
        const latest = list.getEntries().at(-1);
        if (latest) window.benchmark.lcpMs = latest.startTime;
      }).observe({ type: 'largest-contentful-paint', buffered: true });
    }
    // A browser timestamp shared by the tap and its subsequent SPA route.
    document.addEventListener('pointerdown', event => {
      const link = event.target instanceof Element ? event.target.closest('main a[href^="/games/"]') : null;
      if (link) performance.mark('game-press');
    }, { capture: true });
    window.addEventListener('popstate', () => performance.mark('history-pop'), { capture: true });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(18_000);
  const privateRequests = [];
  page.on('request', request => {
    const { pathname, searchParams } = new URL(request.url());
    if (/^\/api\/(catalog\/owners|party\/|.*achievement-progress)/i.test(pathname) ||
        (pathname === '/api/catalog' && (searchParams.has('owners') || searchParams.has('owner')))) {
      privateRequests.push(pathname);
    }
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: profile.cpu });
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', {
    offline: false, latency: profile.latencyMs, downloadThroughput: profile.downloadKbps * 1000 / 8,
    uploadThroughput: profile.uploadKbps * 1000 / 8, connectionType: 'cellular4g',
  });
  return { context, page, privateRequests };
}

async function awaitCards(page, appIds) {
  await page.waitForFunction(ids => {
    const paths = [...document.querySelectorAll('main a[href^="/games/"]')].map(link => link.getAttribute('href'));
    return paths.length === ids.length && paths.every((path, index) => path === `/games/${ids[index]}`);
  }, appIds);
}

async function nextPaint(page) {
  return page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return performance.now();
  });
}

async function captures(page) {
  return page.evaluate(() => {
    const timings = performance.getEntriesByType('resource');
    const bytes = timings.filter(entry => entry.name.startsWith(location.origin + '/'))
      .reduce((sum, entry) => sum + entry.transferSize, 0);
    const jsBytes = timings.filter(entry => /\.js(?:\?|$)/.test(entry.name))
      .reduce((sum, entry) => sum + entry.encodedBodySize, 0);
    const api = timings.filter(entry => entry.name.startsWith(location.origin + '/api/'))
      .map(entry => ({ path: new URL(entry.name).pathname, ms: Math.round(entry.duration), bytes: entry.encodedBodySize }));
    const waterfall = timings.filter(entry => entry.name.startsWith(location.origin + '/'))
      .map(entry => ({ path: new URL(entry.name).pathname, start: Math.round(entry.startTime),
        end: Math.round(entry.responseEnd), bytes: entry.encodedBodySize, source: entry.initiatorType }));
    return { lcpMs: window.benchmark.lcpMs, jsBytes, bytes, api, waterfall };
  });
}

async function waitForImage(page, image) {
  const locator = image.filter({ visible: true }).first();
  await locator.waitFor();
  await locator.evaluate(async element => {
    if (element instanceof HTMLImageElement) await element.decode();
  });
}

async function visibleSearch(page) {
  const input = page.getByPlaceholder('Search Games...').filter({ visible: true });
  await input.waitFor();
  return input;
}

async function detailHeading(page, target) {
  await page.getByRole('heading', { level: 1, name: target.name, exact: true }).waitFor();
  await page.getByText('Benchmark campaign overview with chapters, cooperative missions, and replay challenges.').waitFor();
}

async function catalogFlow(browser, facts, takeScreenshot) {
  const { context, page, privateRequests } = await mobileContext(browser);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(`${site}/games`, { waitUntil: 'domcontentloaded' });
    await awaitCards(page, facts.initialAppIds);
    const catalogMs = await nextPaint(page);
    const firstCard = page.locator(`main a[href="/games/${facts.first.appid}"]`);
    await firstCard.waitFor();
    await waitForImage(page, firstCard.locator('img'));
    const catalogCoverMs = await nextPaint(page);
    const cold = await captures(page);

    const input = await visibleSearch(page);
    await input.focus();
    await page.evaluate(() => performance.mark('search-input'));
    await input.fill(search);
    await awaitCards(page, facts.filteredAppIds);
    const filterMs = await nextPaint(page) - await page.evaluate(() => performance.getEntriesByName('search-input').at(-1).startTime);
    await input.blur();

    const game = page.locator(`main a[href="/games/${facts.target.appid}"]`);
    await game.scrollIntoViewIfNeeded();
    const scrollBefore = await page.evaluate(() => window.scrollY);
    assert.ok(scrollBefore > 300, `Expected a scrolled catalog, got ${scrollBefore}`);
    await game.tap();
    await detailHeading(page, facts.target);
    const detailPaint = await nextPaint(page);
    const press = await page.evaluate(() => performance.getEntriesByName('game-press').at(-1)?.startTime);
    assert.ok(press != null, 'Expected a real tap on a game link');

    await page.goBack({ waitUntil: 'commit' });
    await awaitCards(page, facts.filteredAppIds);
    const backPaint = await nextPaint(page);
    const pop = await page.evaluate(() => performance.getEntriesByName('history-pop').at(-1)?.startTime);
    assert.ok(pop != null, 'Expected a browser Back history event');
    let scrollRestored = true;
    try {
      await page.waitForFunction(y => Math.abs(window.scrollY - y) <= 32, scrollBefore, { timeout: 1500 });
    } catch {
      scrollRestored = false;
    }
    const backRestoredMs = scrollRestored ? await nextPaint(page) - pop : null;
    const scrollAfter = await page.evaluate(() => window.scrollY);
    assert.equal(new URL(page.url()).pathname, '/games');
    const restoredInput = await visibleSearch(page);
    assert.equal(await restoredInput.inputValue(), search, 'Browser Back restores the search');
    if (takeScreenshot) {
      await page.screenshot({ path: `${artifactDir}/sveltekit-catalog.png` });
      await game.tap();
      await detailHeading(page, facts.target);
      await page.getByRole('link', { name: /Back to catalog/i }).tap();
      await awaitCards(page, facts.filteredAppIds);
      await page.waitForFunction(y => Math.abs(window.scrollY - y) <= 32, scrollBefore);
      assert.equal(await (await visibleSearch(page)).inputValue(), search, 'Back to catalog restores the search');
    }
    assert.deepEqual(errors, [], 'Unexpected catalog journey browser errors');
    assert.deepEqual(privateRequests, [], 'Guest journey requested member data');
    return {
      catalogMs, catalogCoverMs, filterMs, detailMs: detailPaint - press, backMs: backPaint - pop, backRestoredMs,
      scrollBefore, scrollAfter, scrollRestored, cold,
    };
  } finally {
    await context.close();
  }
}

async function coldDetail(browser, facts, takeScreenshot) {
  const { context, page, privateRequests } = await mobileContext(browser);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(`${site}/games/${facts.target.appid}`, { waitUntil: 'domcontentloaded' });
    await detailHeading(page, facts.target);
    const deepLinkMs = await nextPaint(page);
    await waitForImage(page, page.locator('main .detail-hero img'));
    const deepLinkCoverMs = await nextPaint(page);
    const deepLink = await captures(page);
    if (takeScreenshot) await page.screenshot({ path: `${artifactDir}/sveltekit-detail.png` });
    assert.deepEqual(errors, [], 'Unexpected direct detail browser errors');
    assert.deepEqual(privateRequests, [], 'Guest detail requested member data');
    return { deepLinkMs, deepLinkCoverMs, deepLink };
  } finally {
    await context.close();
  }
}

function quantile(values, fraction) {
  const sorted = values.filter(value => value != null).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * fraction;
  const low = Math.floor(index);
  return sorted[low] + (sorted[Math.ceil(index)] - sorted[low]) * (index - low);
}

const metrics = [
  ['Cold catalog results painted', 'catalogMs'],
  ['Cold catalog first cover painted', 'catalogCoverMs'],
  ['Search input to matching cards', 'filterMs'],
  ['Game tap to detail content', 'detailMs'],
  ['Back to filtered cards', 'backMs'],
  ['Back to restored scroll', 'backRestoredMs'],
  ['Cold detail link to content', 'deepLinkMs'],
  ['Cold detail link to cover', 'deepLinkCoverMs'],
];

function summarize(samples, facts, browserVersion, elapsed) {
  const format = value => value == null ? '—' : Math.round(value).toLocaleString('en-US');
  const md = [
    '# NerdHub mobile benchmark',
    '',
    `${rounds} measured rounds on Chromium ${browserVersion} with a ${device} viewport and touch input.`,
    `Each round used fresh browser contexts for the catalog journey and direct game link. CPU was throttled ${profile.cpu}× and network emulated at ${profile.latencyMs} ms latency, ${profile.downloadKbps} kbps download, and ${profile.uploadKbps} kbps upload.`,
    `The unified ASP.NET image served SvelteKit and used a MongoDB fixture containing ${facts.gamesInDatabase} games. The search matched ${facts.filteredTotal} games and showed 48 per page.`,
    '',
    'Times are in milliseconds. Each cell shows median / p90. Lower is better.',
    '',
    '| Stage | SvelteKit |',
    '| --- | ---: |',
  ];
  for (const [label, key] of metrics) {
    const values = samples.map(row => row[key]);
    md.push(`| ${label} | ${format(quantile(values, 0.5))} / ${format(quantile(values, 0.9))} |`);
  }
  md.push('', '| Additional observations | SvelteKit |', '| --- | ---: |');
  for (const [label, get] of [['Catalog compressed JS before first cover (kB)', row => row.cold.jsBytes / 1000],
    ['Catalog same-origin transfers before first cover (kB)', row => row.cold.bytes / 1000],
    ['Direct detail compressed JS before cover (kB)', row => row.deepLink.jsBytes / 1000]]) {
    md.push(`| ${label} | ${quantile(samples.map(get), 0.5).toFixed(1)} |`);
  }
  md.push(`| Back scroll restored within 32 px | ${samples.filter(row => row.scrollRestored).length}/${rounds} |`,
    '', `Measured samples took ${Math.round(elapsed / 1000)} seconds in total.`, '');
  return md.join('\n');
}

const facts = await backendData();
await mkdir(artifactDir, { recursive: true });
const browser = await chromium.launch();
const browserVersion = browser.version();
const samples = [];
const started = performance.now();
try {
  // Warm the app and browser process without reusing the browser context.
  const { context, page } = await mobileContext(browser);
  try {
    await page.goto(`${site}/games`, { waitUntil: 'domcontentloaded' });
    await awaitCards(page, facts.initialAppIds);
  } finally {
    await context.close();
  }

  for (let round = 0; round < rounds; round++) {
    const catalog = await catalogFlow(browser, facts, round === 0);
    const detail = await coldDetail(browser, facts, round === 0);
    const row = { round: round + 1, ...catalog, ...detail };
    samples.push(row);
    console.log(`Round ${row.round}: catalog ${Math.round(row.catalogMs)} ms, tap ${Math.round(row.detailMs)} ms, Back ${Math.round(row.backMs)} ms, direct detail ${Math.round(row.deepLinkMs)} ms`);
    await writeFile(`${artifactDir}/samples.json`, JSON.stringify({ profile, device, browserVersion, facts, samples }, null, 2));
  }
  const report = summarize(samples, facts, browserVersion, performance.now() - started);
  await writeFile(`${artifactDir}/summary.md`, report);
  console.log('\n' + report);
} finally {
  await browser.close();
}
