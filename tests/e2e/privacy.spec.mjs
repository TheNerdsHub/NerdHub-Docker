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
      await expect(page.locator('.card-owners summary')).toHaveCount(0);
      await expect(page.getByText('All Owners', { exact: true })).toHaveCount(0);
      await expect(page.locator('main')).not.toContainText(firstSteamId);
    }
    await page.goto('/games/200');
    await expect(page.locator('.detail-hero')).toContainText('2 Owners');
    await expect(page.locator('.playtime-player, a[href*="owner="], a[href="/game-night"]')).toHaveCount(0);
    await page.goto('/game-night');
    await expect(page.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
    expect(requests.filter(url => /\/api\/(catalog\/owners|catalog\?.*owners=|party\/|.*achievement-progress)/i.test(url))).toEqual([]);
  });
}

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
