import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { identity, restrictNetwork, signIn } from './support.mjs';

test('price benchmark verifies batches, offers and an item-only retry', async ({ page }) => {
  test.skip(!process.env.E2E_PRICES, 'Run separately with ./tests/e2e/run.sh --price-benchmark');
  test.setTimeout(180_000);
  await restrictNetwork(page.context());
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const root = '/api/update-jobs';
  async function submit(path, data) {
    const response = await page.request.post(path, { data, headers });
    expect(response.status()).toBe(202);
    return response.json();
  }
  async function finish(id) {
    let status;
    await expect.poll(async () => {
      status = await (await page.request.get(root + '/' + id)).json();
      return status.progress;
    }, { timeout: 130_000, intervals: [500] }).toBe(100);
    return status;
  }
  const observations = async () => (await page.request.get(identity + '/observations')).json();
  const start = performance.now();
  const { operationId } = await submit(root, { kind: 'prices', batchSize: 250 });
  const run = await finish(operationId);
  const elapsedMs = Math.round(performance.now() - start);
  const calls = await observations();
  const metrics = { elapsedMs };
  for (const kind of ['price', 'shops', 'store-lookup', 'store-prices']) {
    const batches = calls.filter(item => item.kind === kind);
    const ids = batches.flatMap(item => item.ids ?? []);
    metrics[kind] = { requests: batches.length, items: ids.length, unique: new Set(ids).size,
      largest: Math.max(0, ...batches.map(item => item.ids?.length ?? 0)) };
  }
  const write = () => writeFile('/artifacts/prices.json', JSON.stringify(metrics, null, 2));
  await write();
  expect(run.result?.failedGameIds).toHaveLength(0);
  expect(run).toMatchObject({ phase: 'Partial', result: {
    totalGamesCount: 5006, skippedDueToBlacklist: [205], failedAppIds: [204],
    steamBatches: 21, attemptedWrites: 5005, confirmedWrites: 5005, conflictedAppIds: [],
    storeGamesChecked: 5057, storeAttemptedWrites: 5005, storeConfirmedWrites: 5005,
    failedGameIds: [], storeConflicts: 0, storeBatchFailures: 0,
  } });
  expect(metrics.price).toEqual({ requests: 21, items: 5005, unique: 5005, largest: 250 });
  expect(metrics.shops.requests).toBe(1);
  for (const kind of ['store-lookup', 'store-prices'])
    expect(metrics[kind]).toEqual({ requests: 26, items: 5005, unique: 5005, largest: 200 });
  const detail = await (await page.request.get('/api/Games/504999')).json();
  expect(detail).toMatchObject({
    steamOffer: { store: 'Steam', price: { final: 1700 } },
    bestOffer: { store: 'GOG', price: { final: 900 } },
  });
  // Only app 204 received a price in the wrong currency. A valid retry must
  // reuse its shop ID and leave the other 5,004 successful records alone.
  const retry = await submit(root + '/' + operationId + '/retry');
  expect(retry.operationIds).toHaveLength(1);
  const recovered = await finish(retry.operationIds[0]);
  expect(recovered).toMatchObject({ phase: 'Completed', result: {
    totalGamesCount: 1, failedAppIds: [], confirmedWrites: 1, storeConfirmedWrites: 1,
  } });
  const retried = (await observations()).slice(calls.length);
  expect(retried).toEqual([
    { kind: 'price', ids: [204], country: 'us' },
    { kind: 'store-prices', ids: ['00000000-0000-4000-8000-000000000204'] },
  ]);
  metrics.retry = { steamAppIds: retried[0].ids, requests: retried.length };
  await write();
});
