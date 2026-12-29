import { expect, test } from '@playwright/test';
import { restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

for (const width of [375, 1280]) {
  test(`planner restores a private draft from two game visits at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    await signIn(page, 'member');
    const posts = [];
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().includes('/api/party/')) posts.push(req);
    });
    await page.goto('/game-night');
    await page.getByLabel('First fixture player').check();
    await page.getByLabel('Second fixture player').check();
    await page.getByLabel('Party Play Status').selectOption('confirmed');
    await page.getByRole('button', { name: 'Find Games' }).click();
    const card = page.getByRole('article').filter({ hasText: 'Fixture Alpha' });
    await card.getByRole('button', { name: 'Add to Shortlist' }).click();
    for (const back of [true, false]) {
      await card.getByRole('link', { name: 'Fixture Alpha' }).click();
      const link = page.getByRole('link', { name: 'Back to Game Night' });
      await expect(link).toHaveAttribute('href', '/game-night');
      if (back) await page.goBack();
      else await link.click();
      await expect(card.getByRole('button', { name: 'Shortlisted' })).toBeVisible();
      await expect(page.getByLabel('Party Play Status')).toHaveValue('confirmed');
      await expect(page.getByLabel('First fixture player')).toBeChecked();
      await expect(page.getByRole('button', { name: 'Remove Fixture Alpha' })).toBeVisible();
    }
    expect(posts).toHaveLength(3);
    for (const req of posts) {
      expect(req.url()).toContain('/plan?');
      expect(req.postDataJSON()).not.toHaveProperty('systems');
    }
    expect(posts[2].postDataJSON().checkPicks).toHaveLength(1);
  });

  test(`one return restores the catalog after a section jump and wishlist filters at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    await signIn(page, 'member');
    await page.route('**/api/steam/games/200/achievements', route =>
      route.fulfill({ json: [{ id: '1', name: 'A first step', hidden: false }] }));
    await page.goto('/games?q=Alpha');
    const card = page.locator('.game-card a[href="/games/200"]');
    await card.click();
    await page.getByRole('link', { name: 'Achievements', exact: true }).click();
    await expect(page).toHaveURL(/#achievements$/);
    await page.getByRole('link', { name: 'Back to Catalog' }).click();
    await expect(page).toHaveURL(/games\?q=Alpha$/);
    await expect(card).toBeFocused();
    await page.goto('/wishlists');
    await page.getByRole('button', { name: 'Deals & Overlap' }).click();
    const search = page.getByPlaceholder('Search Wishlists');
    await search.fill('Alpha');
    await page.getByLabel('Two or More People').check();
    const result = page.getByRole('link', { name: 'Fixture Alpha' });
    await result.click();
    await page.getByRole('link', { name: 'Back to Wishlists' }).click();
    await expect(search).toHaveValue('Alpha');
    await expect(page.getByLabel('Two or More People')).toBeChecked();
    await expect(result).toBeFocused();
  });
}

test('Manage Games re-runs the query and restores focus on Back', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin?section=games&tool=manage');
  const search = page.getByLabel('Game Name or App ID');
  await search.fill('Fixture Alpha');
  await page.getByRole('button', { name: 'Search Catalog' }).click();
  const result = page.getByRole('link', { name: 'Fixture Alpha' });
  await result.click();
  await page.getByRole('link', { name: 'Back to Manage Games' }).click();
  await expect(search).toHaveValue('Fixture Alpha');
  await expect(result).toBeFocused();
});
