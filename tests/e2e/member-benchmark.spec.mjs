import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { restrictNetwork, signIn, waitForApp } from './support.mjs';

test.skip(process.env.E2E_MEMBER_BENCHMARK !== '1', 'Run separately with ./tests/e2e/run.sh --member-benchmark');

test('member benchmark checks party filters, grouped quotes and a single price target', async ({ page }) => {
  test.setTimeout(240_000);
  await waitForApp();
  await restrictNetwork(page.context());
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'member') };

  // Measure the authenticated HTTP round trip and JSON parsing. Keep assertions outside the timer.
  async function request(path, options) {
    const start = performance.now();
    const response = await page.request.fetch(path, options);
    const result = await response.json();
    const ms = Number((performance.now() - start).toFixed(2));
    expect(response.status()).toBe(200);
    await response.dispose();
    return { result, ms };
  }

  async function catalog(number) {
    const { result, ms } = await request('/api/catalog', { params: {
      partyMode: 'native', partyPlayers: 6, partyConnection: 'online', partyCrossplay: true,
      sort: 'name', descending: false, hideNoPrice: true, page: number, includeTotal: number === 1,
    } });
    expect(result).toMatchObject({
      hasMore: true, total: number === 1 ? 2500 : null, unfilteredTotal: number === 1 ? 5057 : null,
    });
    const offset = 48 * (number - 1);
    expect(result.items.map(game => game.appid)).toEqual(Array.from({ length: 48 }, (_, i) => 500000 + 2 * (offset + i)));
    return ms;
  }

  // Count ties sort by speaker, then newest quote first. Page two crosses the 60-quote boundary.
  const newestFirst = Array.from({ length: 15000 }, (_, i) => 14999 - i);
  const expectedQuotes = [0, 1].flatMap(speaker => newestFirst
    .filter(i => [0, 1, 2].some(delta => (i + delta) % 750 === speaker))
    .map(i => [(800000 + i).toString(16).padStart(24, '0'), 'Speaker00' + speaker, 60]));
  async function quotes(number) {
    const { result, ms } = await request('/api/Quotes/page', { params: {
      search: 'team victory', groupBy: 'quotedPersons', sort: 'quoteCount', descending: true,
      page: number, includeTotal: number === 1,
    } });
    expect(result).toMatchObject({
      hasMore: true, total: number === 1 ? 15000 : null, groupedTotal: number === 1 ? 45000 : null,
      unfilteredTotal: number === 1 ? 15053 : null,
    });
    expect(result.items.map(quote => [quote.id, quote.group.label, quote.group.total]))
      .toEqual(expectedQuotes.slice(48 * (number - 1), 48 * number));
    return ms;
  }

  const game = (await request('/api/wishlist-deals', { params: { search: 'Perf Game 1999' } })).result;
  expect(game).toMatchObject({ total: 1, items: [{ appId: 501999, offers: [{ compatible: true, fresh: true }] }] });
  expect(game.items[0].interested).toHaveLength(50);
  const alertsPath = '/api/wishlist-deals/alerts';
  let watch = (await request(alertsPath)).result;
  expect(watch.inbox).toEqual([]);
  const target = { appId: 501999, amount: 1500 };
  async function saveAlert() {
    const data = { ...watch.settings, enabled: true, targets: [target] };
    const { result, ms } = await request(alertsPath, { method: 'PUT', headers, data });
    expect(result.settings).toMatchObject({ enabled: true, revision: data.revision + 1, targets: [target] });
    expect(result.inbox).toMatchObject([{ ...target, name: 'Perf Game 1999', store: 'Steam', country: 'us', currency: 'USD' }]);
    if (watch.inbox.length) expect(result.inbox).toEqual(watch.inbox);
    watch = result;
    return ms;
  }

  // Keep the same member session and browse sequentially, requesting totals only on the first page.
  const round = async () => ({
    catalogPage1: await catalog(1), catalogPage2: await catalog(2),
    quotesPage1: await quotes(1), quotesPage2: await quotes(2), saveAlert: await saveAlert(),
  });
  const warmup = [];
  const observations = [];
  const start = performance.now();
  // Allow the runtime to warm up. Only correctness determines pass or fail.
  while (warmup.length < 12 || performance.now() - start < 9000) warmup.push(await round());
  for (let i = 0; i < 21; i++) observations.push(await round());
  const medianMs = Object.fromEntries(Object.keys(observations[0]).map(key => {
    const times = observations.map(row => row[key]).sort((a, b) => a - b);
    return [key, times[Math.floor(times.length / 2)]];
  }));
  console.log('Member benchmark medians (ms)', medianMs);
  await writeFile('/artifacts/member-benchmark.json', JSON.stringify({ warmup, observations, medianMs }, null, 2) + '\n');
});
