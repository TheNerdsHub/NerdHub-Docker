import { expect, test } from '@playwright/test';
import { app, firstSteamId, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

test('Back restores collapsed quote groups without storing private names in history', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/quotes?q=Seed+quote');
  const alice = page.getByRole('button', { name: 'Alice', exact: true });
  const lounge = page.getByRole('button', { name: 'lounge', exact: true });
  const grouping = page.getByRole('group', { name: 'Group Quotes' });
  await alice.click();
  await grouping.getByRole('button', { name: 'Channel' }).click();
  await lounge.click();
  await expect(lounge).toHaveAttribute('aria-expanded', 'false');
  const profile = page.getByRole('link', { name: 'Profile', exact: true });
  await profile.click();
  const signOut = page.getByRole('button', { name: 'Sign Out', exact: true });
  await expect(signOut).toBeVisible();
  await page.goBack();
  await expect(lounge).toHaveAttribute('aria-expanded', 'false');
  await grouping.getByRole('button', { name: 'Person' }).click();
  await expect(alice).toHaveAttribute('aria-expanded', 'false');
  await profile.click();
  await signOut.click();
  await expect(page).toHaveURL(app + '/');
  const snapshots = await page.evaluate(() => Object.values(sessionStorage).join('\n'));
  expect(snapshots).toContain('quote-group-visibility');
  expect(snapshots).not.toMatch(/alice|lounge/i);
  await signIn(page, 'admin');
  await page.goto('/quotes?q=Seed+quote');
  await expect(alice).toHaveAttribute('aria-expanded', 'true');
});

test('quote searches replace history and stay with the current login while sorting survives sign-out', async ({ page }) => {
  await signIn(page, 'member');
  await page.getByRole('link', { name: 'Quotes', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Search Quotes' });
  const sort = page.getByRole('group', { name: 'Sort Quotes' }).getByRole('button', { name: 'Submitter' });
  await search.fill('Seed quote 11');
  await expect(page).toHaveURL(url => url.searchParams.get('q') === 'Seed quote 11');
  await sort.click();
  await expect(page).toHaveURL(url => url.searchParams.get('sort') === 'submitter');
  await page.goBack();
  await expect(page).toHaveURL(app + '/');
  await page.goto('/quotes');
  await expect(search).toHaveValue('Seed quote 11');
  await page.goto('/profile');
  await page.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(page).toHaveURL(app + '/');
  await signIn(page, 'admin');
  await page.goto('/quotes');
  await expect(search).toHaveValue('');
  await expect(sort).toHaveAttribute('aria-pressed', 'true');
});

test('a fresh login cannot inherit a quote filter even when sign-out was skipped', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/quotes?persons=Alice&channels=lounge&from=2024-04-03&through=2024-04-07');
  const search = page.getByRole('searchbox', { name: 'Search Quotes' });
  await search.fill('Seed quote');
  await expect(page).toHaveURL(url => url.searchParams.get('q') === 'Seed quote');
  await signIn(page, 'admin');
  await page.goto('/quotes?view=table');
  await expect(search).toHaveValue('');
  await expect(page.getByLabel('From Date')).toHaveValue('');
  await expect(page.getByLabel('Through Date')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Clear All Filters' })).toBeDisabled();
});

test('cross-tab sign-out removes quote filters from the old tab even when offline', async ({ page, context }) => {
  await signIn(page, 'member');
  await page.goto('/quotes?view=table&persons=Alice&channels=lounge&groupBy=channel');
  await page.getByRole('searchbox', { name: 'Search Quotes' }).fill('Seed quote');
  await expect(page).toHaveURL(url => url.searchParams.get('q') === 'Seed quote');
  const profile = await context.newPage();
  await profile.goto('/profile');
  await page.route('**/api/session', route => route.fulfill({ status: 503 }));
  await profile.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(profile).toHaveURL(app + '/');
  await expect(page).toHaveURL(app + '/quotes?view=table&groupBy=channel');
  await expect(page.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('nerdhub-quotes'))).toBeNull();
});

test('reloading a search after silent expiry does not put it in the next sign-in destination', async ({ page, context }) => {
  await signIn(page, 'member');
  await page.goto('/quotes');
  const search = page.getByRole('searchbox', { name: 'Search Quotes' });
  await search.fill('Seed quote 11');
  await expect(page).toHaveURL(url => url.searchParams.get('q') === 'Seed quote 11');
  await page.reload();
  await expect(search).toHaveValue('Seed quote 11');
  await context.clearCookies();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
  await expect(page).toHaveURL(app + '/quotes?groupBy=quotedPersons');
  await page.locator('main').getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in as admin' }).click();
  await expect(search).toHaveValue('');
});

test('expiry drops a stale quote search but an explicit shared link survives sign-in', async ({ page, context }) => {
  await signIn(page, 'member');
  await page.goto('/quotes');
  const search = page.getByRole('searchbox', { name: 'Search Quotes' });
  await search.fill('Seed quote 11');
  await expect(page).toHaveURL(url => url.searchParams.get('q') === 'Seed quote 11');
  await context.clearCookies();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
  await expect(page).toHaveURL(app + '/quotes?groupBy=quotedPersons');
  const shared = '/quotes?q=Seed+quote&channels=lounge&groupBy=channel';
  await page.goto(shared);
  await page.locator('main').getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.getByRole('button', { name: 'Sign in as admin' }).click();
  await expect(page).toHaveURL(app + shared);
  await expect(search).toHaveValue('Seed quote');
  await expect(page.getByRole('button', { name: 'lounge ×' })).toBeVisible();
  await page.goto('/quotes');
  await expect(search).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Clear All Filters' })).toBeDisabled();
});

for (const width of [375, 1280]) {
  test('guests see only counts and cannot restore private filters at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    const requests = [];
    page.on('request', req => requests.push(req.url()));
    await page.goto('/');
    await expect(page.locator('.card-owners').first()).toContainText(/Owners?/);
    await expect(page.locator('.card-owners summary, a[href="/game-night"]')).toHaveCount(0);
    await page.evaluate(id => localStorage.setItem('nerdhub-catalog', JSON.stringify({ owners: [id] })), firstSteamId);
    for (const path of ['/games', '/games?owner=' + firstSteamId + '&owners=' + firstSteamId]) {
      await page.goto(path);
      await expect(page.locator('.card-owners').first()).toContainText('2 Owners');
      await expect(page).toHaveURL(app + '/games');
      await expect(page.locator('.card-owners summary')).toHaveCount(0);
      await expect(page.getByText('All Owners', { exact: true })).toHaveCount(0);
      await expect(page.locator('main')).not.toContainText(firstSteamId);
    }
    const publicFilters = '/games?q=Fixture+Alpha&multiOwner=true';
    await page.goto(publicFilters + '&owner=' + firstSteamId + '&owners=' + firstSteamId);
    await expect(page).toHaveURL(app + publicFilters);
    await page.locator('main a[href="/games/200"]').click();
    await expect(page.locator('.detail-hero')).toContainText('2 Owners');
    await expect(page.getByRole('link', { name: /Back to Catalog/ })).toHaveAttribute('href', publicFilters);
    await expect(page.locator('.playtime-player, a[href*="owner="], a[href="/game-night"]')).toHaveCount(0);
    await page.goto('/game-night');
    await expect(page.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
    expect(requests.filter(url => /\/api\/(catalog\/owners|catalog\?.*owners=|party\/|.*achievement-progress)/i.test(url))).toEqual([]);
  });
}

test('cross-tab sign-out clears private filters even when the session check is offline', async ({ page, context }) => {
  await signIn(page, 'member');
  const publicFilters = '/games?q=Fixture+Alpha&multiOwner=true';
  const privateFilters = publicFilters + '&owners=' + firstSteamId;
  await page.goto(privateFilters);
  await expect(page.locator('.card-owners summary')).toContainText('2 Owners');
  await expect(page).toHaveURL(app + privateFilters);
  await page.evaluate(id => {
    localStorage.setItem('nerdhub-catalog', JSON.stringify({ owners: [id], owner: id, multiOwner: true }));
    localStorage.setItem('gamesPage_owners', JSON.stringify([id]));
  }, firstSteamId);
  const profile = await context.newPage();
  await profile.goto('/profile');
  await page.route('**/api/session', route => route.fulfill({ status: 503, json: { message: 'Unavailable' } }));
  await profile.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(profile).toHaveURL(app + '/');
  await expect(page).toHaveURL(app + publicFilters);
  await expect(page.locator('.card-owners')).toContainText('2 Owners');
  await expect(page.locator('.card-owners summary')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(firstSteamId);
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('nerdhub-catalog')))).toEqual({ multiOwner: true });
  expect(await page.evaluate(() => localStorage.getItem('gamesPage_owners'))).toBeNull();
});

test('losing the cookie clears player data on focus and Back', async ({ page, context }) => {
  await signIn(page, 'member');
  await page.goto('/games/200');
  await expect(page.locator('.playtime-player').first()).toBeVisible();
  await page.goto('/game-night');
  await expect(page.getByLabel('First fixture player')).toBeVisible();
  await context.clearCookies();
  await Promise.all([page.waitForEvent('load'), page.evaluate(() => window.dispatchEvent(new Event('focus')))]);
  await expect(page.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(app + '/games/200');
  await expect(page.locator('.detail-hero')).toContainText('2 Owners');
  await expect(page.locator('.playtime-player')).toHaveCount(0);
});

test('Back to a warm catalog rechecks a silently expired login before showing private results', async ({ page, context }) => {
  await signIn(page, 'member');
  const publicFilters = '/games?q=Fixture+Alpha';
  await page.goto(publicFilters + '&owners=' + firstSteamId);
  await expect(page.locator('.card-owners summary')).toContainText('2 Owners');
  await page.locator('main a[href="/games/200"]').click();
  await expect(page.locator('.playtime-player').first()).toBeVisible();

  // No focus or local storage notification. The catalog, directory and facets
  // are all still in memory, so no member request would normally produce a 401.
  await context.clearCookies();
  await page.goBack();
  await expect(page).toHaveURL(app + publicFilters);
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
  await expect(page.locator('.card-owners')).toContainText('2 Owners');
  await expect(page.locator('.card-owners summary')).toHaveCount(0);
  await expect(page.getByText('All Owners', { exact: true })).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(firstSteamId);
});

test('Forward cannot replay cached activity when the session cannot be verified', async ({ page, context }) => {
  await signIn(page, 'member');
  await page.goto('/games?q=Fixture+Alpha');
  await page.locator('main a[href="/games/200"]').click();
  await expect(page.locator('.playtime-player').first()).toBeVisible();
  await page.goBack();
  await expect(page.locator('.card-owners summary')).toContainText('2 Owners');
  await context.clearCookies();
  await page.route('**/api/session', route => route.fulfill({ status: 503 }));
  const fresh = page.waitForEvent('load');
  await page.goForward();
  await fresh;
  await expect(page).toHaveURL(app + '/games/200');
  await expect(page.locator('.detail-hero')).toContainText('2 Owners');
  await expect(page.locator('.playtime-player, a[href*="owner="]')).toHaveCount(0);
});

test('a normal link to a warm catalog rechecks a silently expired login', async ({ page, context }) => {
  await signIn(page, 'member');
  await page.goto('/games');
  await expect(page.locator('.card-owners summary').first()).toBeVisible();
  const sessions = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname === '/api/session') sessions.push(request.url());
  });
  await page.locator('main a[href="/games/200"]').click();
  await expect(page.locator('.playtime-player').first()).toBeVisible();
  expect(sessions).toHaveLength(1);

  await context.clearCookies();
  // This link reuses the previous catalog, but does not trigger popstate.
  await page.getByRole('link', { name: 'Games', exact: true }).click();
  await expect(page).toHaveURL(app + '/games');
  await expect(page.getByRole('button', { name: 'Sign In', exact: true })).toBeVisible();
  await expect(page.locator('.card-owners').first()).toBeVisible();
  await expect(page.locator('.card-owners summary')).toHaveCount(0);
  await expect(page.getByText('All Owners', { exact: true })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(app + '/games/200');
  await expect(page.locator('.detail-hero')).toContainText('2 Owners');
  await expect(page.locator('.playtime-player')).toHaveCount(0);
});

test('a hover preload cannot show private activity while verification is pending or offline', async ({ page, context }) => {
  await signIn(page, 'member');
  await page.goto('/games?q=Fixture+Alpha');
  await expect(page.locator('.card-owners summary')).toContainText('2 Owners');
  const card = page.locator('main a[href="/games/200"]');
  const preload = page.waitForResponse('**/api/Games/200');
  await card.hover();
  expect((await (await preload).json()).playtimeByUser).toBeTruthy();

  await context.clearCookies();
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  await page.route('**/api/session', async route => {
    await hold;
    await route.fulfill({ status: 503 });
  });
  const fresh = page.waitForEvent('load');
  try {
    await card.click();
    await expect(page).toHaveURL(app + '/games/200');
    await expect(page.locator('.detail-hero, .playtime-player')).toHaveCount(0);
  } finally { release(); }
  await fresh;
  await expect(page.locator('.detail-hero')).toContainText('2 Owners');
  await expect(page.locator('.playtime-player, a[href*="owner="]')).toHaveCount(0);
});

test('returning to a cached filter with goto discards the private criterion after expiry', async ({ page, context }) => {
  await signIn(page, 'member');
  const path = '/games?q=Fixture+Alpha';
  const owner = '&owners=' + firstSteamId;
  await page.goto(path + owner);
  await expect(page.locator('.card-owners summary')).toContainText('2 Owners');
  const toggle = page.getByRole('button', { name: '2+ Owners', exact: true });
  await toggle.click();
  await expect(page).toHaveURL(app + path + '&multiOwner=true' + owner);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await context.clearCookies();
  await toggle.click();
  await expect(page).toHaveURL(app + path);
  await expect(page.locator('.card-owners')).toContainText('2 Owners');
  await expect(page.locator('.card-owners summary')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText(firstSteamId);
});

test('an offline background check keeps active admin input but a new section requires access', async ({ page, context }) => {
  await signIn(page, 'admin');
  await page.goto('/admin?section=games');
  const input = page.getByLabel('Game Name or App ID');
  await input.fill('unsubmitted search');
  await page.route('**/api/session', route => route.fulfill({ status: 503 }), { times: 1 });
  const check = page.waitForResponse('**/api/session');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect((await check).status()).toBe(503);
  await expect(input).toHaveValue('unsubmitted search');
  await context.clearCookies();
  await page.getByRole('link', { name: 'About', exact: true }).click();
  await expect(page).toHaveURL(app + '/admin?section=about');
  await expect(page.getByRole('heading', { name: 'Administrator Access Required' })).toBeVisible();
  await expect(input).toHaveCount(0);
});
