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

test('a free LAN mode takes priority over a mod on desktop and narrow game cards', async ({ page }) => {
  await signIn(page, 'member');
  await page.route('**/api/catalog?*', async route => {
    const response = await route.fetch();
    const data = await response.json();
    const game = data.items.find(item => item.appid === 200);
    if (game) {
      const freeVersions = [{ store: 'GOG', withAds: false }];
      game.partyPlay = {
        minPlayers: 2, maxPlayers: 4, singleCopy: false,
        additionalModes: [{ minPlayers: 2, maxPlayers: 5, connection: 'lan', freeVersions }],
        mod: { minPlayers: 2, maxPlayers: 8, name: 'Fixture mod', allPlayers: true, freeVersions },
      };
    }
    await route.fulfill({ response, json: data });
  });
  await page.goto('/');
  await page.getByRole('link', { name: 'Browse Games', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search Games' });
  await search.fill('Fixture');
  await expect(page).toHaveURL(/q=Fixture/);
  await search.fill('200');
  await expect(page).toHaveURL(/q=200/);
  const card = page.locator('.game-card').filter({ hasText: 'Fixture Alpha' });
  const link = card.getByRole('link');
  await expect(link).toContainText('Free on GOG · LAN');
  await expect(link).not.toContainText('Mod required');
  await page.mouse.move(0, 0);
  const border = await card.evaluate(el => getComputedStyle(el).borderColor);
  await link.hover();
  await expect(card).not.toHaveCSS('border-color', border);
  await card.locator('summary').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(link).toBeFocused();
  await expect(link).toHaveCSS('outline-style', 'solid');
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(link).toContainText('Free on GOG · LAN');
  expect(await card.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await card.locator('summary').click();
  await expect(card).toContainText('First fixture player');
  await page.goBack();
  await expect(page).toHaveURL(app + '/');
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
  const settings = await manifest.json();
  expect(settings).toMatchObject({
    start_url: '/', display: 'standalone', name: 'NerdHub', theme_color: '#0c1120', background_color: '#0c1120',
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(app + '/games/200');
  await expect(page.getByRole('heading', { name: 'Fixture Alpha' })).toBeVisible();
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', settings.theme_color);
  expect(settings.icons).toHaveLength(2);
  for (const [index, rel] of ['icon', 'apple-touch-icon'].entries()) {
    const icon = settings.icons[index];
    const link = page.locator(`link[rel="${rel}"]`);
    await expect(link).toHaveJSProperty('href', new URL(icon.src, app).href);
    const response = await page.request.get(icon.src);
    expect(response.headers()['content-type']).toBe(icon.type);
    if (rel === 'icon') {
      await expect(link).toHaveAttribute('type', icon.type);
      await expect(link).toHaveAttribute('sizes', icon.sizes);
      expect((await response.body()).length).toBeLessThan(16 * 1024);
    }
    const size = await page.evaluate(async src => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return `${image.naturalWidth}x${image.naturalHeight}`;
    }, icon.src);
    expect(size).toBe(icon.sizes);
  }
});
