import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { restrictNetwork, signIn, waitForApp } from './support.mjs';

test('catalog benchmark', async ({ page }) => {
  test.skip(!process.env.E2E_CATALOG, 'Run separately with ./tests/e2e/run.sh --catalog-benchmark');
  test.setTimeout(240_000);
  await waitForApp();
  await restrictNetwork(page.context());
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const samples = [];
  const id = i => (500000 + i).toString(16).padStart(24, '0');
  const get = async params => {
    const response = await page.request.get('/api/catalog', { params });
    expect(response.status()).toBe(200);
    return response.json();
  };
  for (let merges = 0; merges <= 100; merges++) {
    if (merges) {
      const response = await page.request.post('/api/Games/merge', {
        headers, data: { sourceId: id(300 + merges), targetId: id(500 + merges) },
      });
      expect(response.status()).toBe(204);
    }
    if (![0, 1, 100].includes(merges)) continue;
    for (const params of [
      { hideNoPrice: true, includeTotal: true },
      { hideNoPrice: true, includeTotal: false },
      { hideNoPrice: true, includeTotal: true, search: 'Test Game 412' },
      { hideNoPrice: false, includeTotal: true },
      { includeTotal: true, availableOn: 'PC', availableFrom: 'Steam', ownedOn: 'PC', search: 'Test Game ' },
    ]) {
      const warmup = await get(params);
      const count = params.availableOn ? 5000 - merges : params.search ? 11 : (params.hideNoPrice ? 5056 : 5057) - merges;
      expect(warmup.items).toHaveLength(Math.min(count, 48));
      expect(warmup.total).toBe(params.includeTotal ? count : null);
      if (params.availableOn) {
        expect(warmup.items.every(card => card.availability.platforms.includes('PC') &&
          card.availability.stores.includes('Steam'))).toBe(true);
      }
      expect(warmup.unfilteredTotal).toBe(params.includeTotal ? 5057 - merges : null);
      const times = [];
      for (let repeat = 0; repeat < 7; repeat++) {
        const start = performance.now();
        const result = await get(params);
        times.push(Math.round(performance.now() - start));
        expect(result).toEqual(warmup);
      }
      times.sort((a, b) => a - b);
      samples.push({ merges, params, medianMs: times[3], times });
      console.log(merges, JSON.stringify(params), times[3], 'ms');
    }
    if (merges) {
      const byId = await get({ search: '500301' });
      expect(byId.items).toMatchObject([{ appid: 500501, mergedAppIds: [500301] }]);
    }
  }
  await writeFile('/artifacts/catalog.json', JSON.stringify(samples, null, 2));
});
