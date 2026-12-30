import { expect, test } from '@playwright/test';
import { answerConfirmation, restrictNetwork, signIn } from './support.mjs';

const game = {
  id: '891b00000000000000000001', name: 'Glass Forest', appid: null, ownerCount: 0, editRevision: 3,
  igdbId: 511, platformName: 'PC', librarySource: null,
};
const port = { ...game, id: '891b00000000000000000002', igdbId: 512, platformName: 'Nintendo Switch' };
const result = {
  checked: 1, updated: 1, newStores: 1, unmatched: 0, ambiguous: 0, failed: 0, failedGameIds: [],
  changes: [{ gameId: game.id, name: game.name, added: ['GOG'] }],
};
const progress = { phase: 'Completed', progress: 100, result,
  message: '1 checked · 1 updated · 1 new store link · 0 unmatched · 0 ambiguous · 0 failed' };
const button = (page, name) => page.getByRole('button', { name, exact: true });
const refresh = page => button(page, 'Refresh Platform & Storefront Availability');
const scope = page => page.getByLabel('Games to Refresh');

test.beforeEach(async ({ context, page }) => {
  await restrictNetwork(context);
  await signIn(page, 'admin');
});

// Exercise the UI with predictable progress, including a delayed completion while editing.
// The IGDB suite separately exercises the durable worker with real MongoDB writes.
async function jobs(page, waitUntil) {
  const sent = [];
  await page.route('**/api/Games/providers', route => route.fulfill({ json: { igdb: true } }));
  await page.route('**/api/update-jobs**', async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      sent.push(request.postDataJSON());
      return route.fulfill({ status: 202, json: { operationId: 'refresh' + sent.length } });
    }
    if (new URL(request.url()).pathname === '/api/update-jobs') {
      return route.fulfill({ json: [{
        operationId: 'refresh1', kind: 'Availability', queuedAt: new Date().toISOString(), attempt: 1, progress,
      }] });
    }
    if (waitUntil) await waitUntil;
    return route.fulfill({ json: progress });
  });
  return sent;
}

test('refresh all, missing, or a selected edition from the registry and review the report in run history', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await page.goto('/admin?section=platforms');
  await expect(page.getByText('Configure IGDB to refresh availability automatically.')).toBeVisible();
  await expect(refresh(page)).toHaveCount(0);
  const sent = await jobs(page);
  await page.route('**/api/catalog?**', route => route.fulfill({ json: { items: [game], hasMore: false } }));
  await page.route('**/api/Games/by-id/' + game.id, route => route.fulfill({ json: { ...game, editions: [game, port] } }));
  await page.reload();
  await refresh(page).click();
  await expect(page.getByText(progress.message)).toBeVisible();
  await page.getByText('Store Link Report (1)').click();
  await page.setViewportSize({ width: 1200, height: 820 });
  await page.getByRole('region', { name: 'Platform and storefront availability' })
    .screenshot({ path: '/artifacts/availability-refresh.png', animations: 'disabled' });
  await page.setViewportSize({ width: 375, height: 760 });
  await scope(page).selectOption('missing');
  await refresh(page).click();
  await expect(refresh(page)).toBeEnabled();
  await scope(page).selectOption('edition');
  await expect(refresh(page)).toBeDisabled();
  await page.getByLabel('Game Title or Steam App ID').fill(game.name);
  await button(page, 'Find Game').click();
  await button(page, 'Glass Forest · PC').click();
  await expect(refresh(page)).toBeDisabled();
  await page.getByLabel('Edition to Refresh').selectOption(port.id);
  await refresh(page).click();
  await expect(refresh(page)).toBeEnabled();
  expect(sent).toEqual([
    { kind: 'availability' }, { kind: 'availability', missingOnly: true }, { kind: 'availability', gameId: port.id },
  ]);
  await page.getByText('Store Link Report (1)').click();
  await expect(page.getByRole('link', { name: game.name })).toHaveAttribute('href', '/games/' + game.id);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.goto('/admin?section=maintenance&tool=runs');
  await button(page, 'Details').click();
  await page.getByText('Store Link Report (1)').click();
  await expect(page.getByText('Added GOG', { exact: false })).toBeVisible();
});

test('run history requests cancellation only after confirmation', async ({ page }) => {
  const run = { operationId: 'refresh1', kind: 'Availability', queuedAt: new Date().toISOString(),
    progress: { phase: 'Running', progress: 30, message: 'Checking stores' } };
  await page.route('**/api/update-jobs?*', route => route.fulfill({ json: [run] }));
  await page.route('**/api/update-jobs/refresh1/cancel', route => {
    run.cancelRequestedAt = new Date().toISOString();
    return route.fulfill({ status: 204 });
  });
  await page.goto('/admin?section=maintenance&tool=runs');
  await button(page, 'Cancel Run').click();
  await answerConfirmation(page, 'No', /Stop this run/);
  expect(run.cancelRequestedAt).toBeUndefined();
  await button(page, 'Cancel Run').click();
  await answerConfirmation(page, 'Yes', /Stop this run/);
  await expect(button(page, 'Stopping…')).toBeDisabled();
});

test('a clean refresh reopens Store Links on the selected edition with the new links and completed report', async ({ page }) => {
  const sent = await jobs(page);
  await page.route('**/api/Games/by-id/' + game.id, route => route.fulfill({ json: { ...game, editions: [game, port] } }));
  for (const edition of [game, port]) {
    await page.route('**/api/Games/by-id/' + edition.id + '/editor', route => route.fulfill({ json: {
      rootId: game.id, igdbEnabled: true, manualFields: [], excludedStoreIds: [], defaults: {}, sources: {},
      edition: { ...edition, storefronts: sent.length ? [{
        name: 'GOG', storeId: 'gog', source: 'IGDB', group: 'First-Party PC', priority: 2, url: 'https://www.gog.com/game/glass_forest',
      }] : [] },
    } }));
  }
  await page.goto('/games/' + game.id);
  await button(page, 'Edit Game').click();
  const form = page.getByRole('region', { name: 'Edit Game Details' });
  await form.getByLabel('Edition to Edit').selectOption(port.id);
  await expect(form.getByText(/Edition 891b00000000000000000002/)).toBeVisible();
  const storeLinks = form.getByText('Store Links', { exact: true });
  await storeLinks.click();
  await button(form, 'Refresh This Edition').click();
  await expect(form.getByText(progress.message)).toBeVisible();
  await expect(storeLinks).toBeFocused();
  expect(sent).toEqual([{ kind: 'availability', gameId: port.id }]);
  await expect(form.getByLabel('Edition to Edit')).toHaveValue(port.id);
  await expect(form.getByText('Store Link Report (1)')).toBeVisible();
  await expect(form.locator('a[href="https://www.gog.com/game/glass_forest"]')).toBeVisible();
});

test('an edition refresh never drops an intervening draft or submits the editor form', async ({ page }) => {
  let finish;
  const sent = await jobs(page, new Promise(resolve => { finish = resolve; }));
  await page.route('**/api/Games/by-id/' + game.id, route => route.fulfill({ json: game }));
  await page.route('**/api/Games/by-id/' + game.id + '/editor', route => route.fulfill({ json: {
    rootId: game.id, edition: game, igdbEnabled: true, manualFields: [], excludedStoreIds: [], defaults: {}, sources: {},
  } }));
  await page.goto('/games/' + game.id);
  await button(page, 'Edit Game').click();
  const form = page.getByRole('region', { name: 'Edit Game Details' });
  await form.getByText('Store Links', { exact: true }).click();
  try {
    await button(form, 'Refresh This Edition').click();
    await expect.poll(() => sent).toEqual([{ kind: 'availability', gameId: game.id }]);
    await form.getByLabel('Game Title', { exact: true }).fill('Unsaved Forest');
  } finally { finish(); }
  await expect(form.getByText(/Your draft is still open/)).toBeVisible();
  await expect(form.getByLabel('Game Title', { exact: true })).toHaveValue('Unsaved Forest');
  await expect(button(form, 'Refresh This Edition')).toBeDisabled();
});

test('schedules keep the exact selected edition and clear it when scope changes', async ({ page }) => {
  await jobs(page);
  let saved = { id: 'existing', task: { kind: 'availability', gameId: port.id }, enabled: true,
    nextRunAt: new Date(Date.now() + 3600_000).toISOString(), timeZoneId: 'UTC', frequency: 'weekly' };
  await page.route('**/api/Games/by-id/' + port.id, route =>
    route.fulfill({ json: { ...game, editions: [game, port] } }));
  await page.route('**/api/scheduled-tasks', route => route.fulfill({ json: [saved] }));
  await page.route('**/api/scheduled-tasks/existing', route => {
    saved = { ...saved, ...route.request().postDataJSON() };
    return route.fulfill({ json: saved });
  });
  await page.goto('/admin?section=schedules');
  await button(page, 'Edit').click();
  await expect(page.getByLabel('Edition to Refresh')).toHaveValue(port.id);
  await scope(page).selectOption('missing');
  await button(page, 'Save Changes').click();
  await expect(page.getByText('Schedule updated.')).toBeVisible();
  expect(saved.task).toEqual({ kind: 'availability', missingOnly: true });
  await button(page, 'Edit').click();
  await expect(scope(page)).toHaveValue('missing');
  await page.getByLabel('Task', { exact: true }).selectOption('metadata');
  await button(page, 'Save Changes').click();
  await expect(page.getByText('Schedule updated.')).toBeVisible();
  expect(saved.task).toEqual({ kind: 'metadata' });
  await button(page, 'Delete').click();
  await answerConfirmation(page, 'No', /Delete the schedule for game detail refresh/);
  await expect(button(page, 'Edit')).toBeEnabled();
});
