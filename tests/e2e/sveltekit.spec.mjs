import { expect, test } from '@playwright/test';
import { app, firstSteamId, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

test('only the bare catalog restores saved preferences and shared searches use URL filters', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem('gamesPage_q', JSON.stringify('Fixture Al'));
    localStorage.setItem('gamesPage_tags', JSON.stringify(['Action']));
  });
  await page.goto('/games');
  await expect(page.getByPlaceholder('Search Games...').filter({ visible: true })).toHaveValue('Fixture Al');
  await expect(page.locator('main a[href="/games/200"]')).toBeVisible();
  await expect(page.locator('main a[href="/games/201"]')).toHaveCount(0);

  await page.goto('/games?q=Fixture+Alpine');
  await expect(page.locator('main a[href="/games/201"]')).toBeVisible();

  await page.goto('/games?q=Fixture+Alpine&genres=Adventure');
  await expect(page.getByPlaceholder('Search Games...').filter({ visible: true })).toHaveValue('Fixture Alpine');
  await expect(page.locator('main a[href="/games/201"]')).toBeVisible();
  await expect(page.locator('main a[href="/games/200"]')).toHaveCount(0);
});

test('Load More keeps saved sorting and supports manual recovery after a request fails', async ({ page }) => {
  await page.addInitScript(() => {
    window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  });
  let attempts = 0;
  await page.route('**/api/catalog?*', route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('page') !== '2') return route.continue();
    expect(params.get('sort')).toBe('name');
    expect(params.get('includeTotal')).toBe('false');
    attempts++;
    return attempts === 1 ? route.fulfill({ status: 503 }) : route.continue();
  });
  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem('gamesPage_sortBy', JSON.stringify('name'));
  });
  await page.goto('/games');
  const cards = page.locator('.games-grid .game-card');
  await expect(cards).toHaveCount(48);
  await page.getByRole('button', { name: 'Load More' }).click();
  await expect(page.getByRole('alert')).toContainText('Couldn’t load more games');
  await expect(cards).toHaveCount(48);
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(cards.nth(48)).toBeVisible();
  expect(attempts).toBe(2);
  await expect(page.getByLabel('Sort By')).toHaveValue('name');
  await expect(page).toHaveURL(app + '/games');
});

test('quote archive restores stored facets and groups the results', async ({ page }) => {
  await signIn(page, 'member');
  await page.evaluate(() => {
    localStorage.setItem('quotesPage_sortBy', JSON.stringify('submitter'));
    localStorage.setItem('quotesPage_selectedPersons', JSON.stringify(['Alice']));
    localStorage.setItem('quotesPage_dateFrom', JSON.stringify('2024-04-03'));
    localStorage.setItem('quotesPage_dateTo', JSON.stringify('2024-04-03'));
  });
  await page.goto('/quotes?view=kanban');
  await expect(page.getByRole('tab', { name: 'Kanban' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'Alice' })).toBeVisible();
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'Bob' })).toHaveCount(0);
  await page.getByRole('group', { name: 'Group Quotes' }).getByRole('button', { name: 'Channel' }).click();
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'lounge' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete Quote' })).toHaveCount(0);
});

test('clipboard actions and edits to identity mappings work from the owner menu', async ({ page }) => {
  await signIn(page, 'member');
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: text => { window.testClipboard = text; } } });
  });
  await page.goto('/games/200');
  await page.getByRole('button', { name: 'Actions for First fixture player' }).press('ArrowDown');
  const copy = page.getByRole('menuitem', { name: 'Copy Steam ID' });
  await expect(copy).toBeFocused();
  await copy.press('Enter');
  expect(await page.evaluate(() => window.testClipboard)).toBe(firstSteamId);

  const csrf = await signIn(page, 'admin');
  const before = await page.request.get('/api/Games/get-all-usernames');
  expect(before.ok()).toBe(true);
  const original = (await before.json()).find(mapping => mapping.steamId === firstSteamId);
  expect(original).toBeTruthy();
  try {
    await page.goto('/admin?section=accounts');
    await page.getByRole('button', { name: 'Edit First fixture player' }).click();
    await expect(page.getByLabel('Steam ID', { exact: true })).toHaveValue(firstSteamId);
    await expect(page.getByLabel('Nickname (Optional)', { exact: true })).toHaveValue(original.nickname);
    await page.getByLabel('Nickname (Optional)', { exact: true }).fill('Edited fixture owner');
    await page.getByRole('button', { name: 'Save Account' }).click();
    await expect(page.getByRole('row').filter({ hasText: 'Edited fixture owner' })).toBeVisible();
    await page.goto('/games/200');
    await expect(page.getByRole('button', { name: 'Actions for Edited fixture owner' })).toBeVisible();
  } finally {
    const restored = await page.request.post('/api/Games/add-or-update-user-mapping', {
      data: original, headers: { 'X-CSRF-TOKEN': csrf },
    });
    expect(restored.ok()).toBe(true);
  }
});

test('prerenders public shells and serves hashed assets with production cache headers', async ({ page }) => {
  for (const [route, heading] of [['/', 'Welcome to NerdHub'], ['/games', 'Game Library']]) {
    const response = await page.request.get(route);
    expect(response.status()).toBe(200);
    expect(response.headers()['cache-control']).toBe('no-cache');
    const title = (await response.text()).match(/<h1\b[^>]*>(.*?)<\/h1>/s)?.[1];
    expect(title?.replace(/<[^>]+>/g, '')).toBe(heading);
  }
  const manifest = await page.request.get('/manifest.json');
  expect(manifest.ok()).toBe(true);
  expect(await manifest.json()).toMatchObject({ start_url: '/', display: 'standalone' });
  await page.goto(app + '/games/200');
  await expect(page.getByRole('heading', { name: 'Fixture Alpha' })).toBeVisible();
});
