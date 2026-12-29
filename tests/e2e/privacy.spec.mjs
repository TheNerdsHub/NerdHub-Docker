import { expect, test } from '@playwright/test';
import { app, firstSteamId, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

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
