import { expect, test } from '@playwright/test';
import { app, firstSteamId, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

test('only the bare catalog restores saved preferences and shared searches use URL filters', async ({ page }) => {
  await page.goto('/about');
  await page.evaluate(() => {
    localStorage.setItem('gamesPage_q', JSON.stringify('Fixture Al'));
    localStorage.setItem('gamesPage_tags', JSON.stringify(['Action']));
  });
  await page.goto('/games');
  await expect(page.getByPlaceholder('Search games...').filter({ visible: true })).toHaveValue('Fixture Al');
  await expect(page.locator('main a[href="/games/200"]')).toBeVisible();
  await expect(page.locator('main a[href="/games/201"]')).toHaveCount(0);

  await page.goto('/games?q=Fixture+Alpine');
  await expect(page.locator('main a[href="/games/201"]')).toBeVisible();

  await page.goto('/games?q=Fixture+Alpine&genres=Adventure');
  await expect(page.getByPlaceholder('Search games...').filter({ visible: true })).toHaveValue('Fixture Alpine');
  await expect(page.locator('main a[href="/games/201"]')).toBeVisible();
  await expect(page.locator('main a[href="/games/200"]')).toHaveCount(0);
});

test('pagination carries effective preferences into the catalog URL', async ({ page }) => {
  await page.goto('/about');
  await page.evaluate(() => {
    localStorage.setItem('gamesPage_sortBy', JSON.stringify('name'));
  });
  await page.goto('/games');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(`${app}/games?sort=name&page=2`);
  await page.getByRole('button', { name: 'Previous', exact: true }).click();
  await expect(page).toHaveURL(`${app}/games?sort=name`);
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
  await page.getByRole('group', { name: 'Group quotes' }).getByRole('button', { name: 'Channel' }).click();
  await expect(page.getByRole('tabpanel').getByRole('heading', { name: 'lounge' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete quote' })).toHaveCount(0);
});

test('clipboard actions and edits to identity mappings work from the owner menu', async ({ page }) => {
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
    await page.goto('/admin');
    await page.getByRole('button', { name: 'Actions for First fixture player' }).click();
    await page.getByRole('menuitem', { name: 'Edit Mapping' }).click();
    await expect(page.getByLabel('Steam ID', { exact: true })).toHaveValue(firstSteamId);
    await expect(page.getByLabel('Nickname (optional)', { exact: true })).toHaveValue(original.nickname);
    await page.getByLabel('Nickname (optional)', { exact: true }).fill('Edited fixture owner');
    await page.getByRole('button', { name: 'Save account' }).click();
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
  for (const [route, heading] of [['/', 'Welcome to NerdHub'], ['/games', 'Game Library'], ['/about', 'System Info']]) {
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
