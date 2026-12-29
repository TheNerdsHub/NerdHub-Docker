import { expect, test } from '@playwright/test';
import { app, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

async function selectPlayers(page) {
  await page.getByLabel('First fixture player').check();
  await page.getByLabel('Second fixture player').check();
}

// Replace the login without sending a focus or storage event to the page.
// This exercises the Back path even when the session watcher has not run yet.
async function otherLogin(page) {
  await signIn(page, 'guest');
  const cookies = await page.context().cookies(app);
  await page.context().clearCookies();
  return cookies;
}

for (const change of ['sign-out', 'another login', 'an unavailable session check']) {
  test(`returning to the planner after ${change} never sends the old draft`, async ({ page }) => {
    const other = change === 'another login' && await otherLogin(page);
    const token = await signIn(page, 'member');
    await page.goto('/game-night');
    await selectPlayers(page);
    await page.getByRole('button', { name: 'Find Games' }).click();
    const card = page.getByRole('article').filter({ hasText: 'Fixture Alpha' });
    await card.getByRole('button', { name: 'Add to Shortlist' }).click();
    await card.getByRole('link', { name: 'Fixture Alpha' }).click();
    await expect(page.getByRole('link', { name: 'Back to Game Night' })).toBeVisible();

    const posts = [];
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().includes('/api/party/')) posts.push(request.url());
    });
    if (other) await page.context().addCookies(other);
    else if (change === 'sign-out') {
      await expect(await page.request.post('/api/session/logout', {
        headers: { 'X-CSRF-TOKEN': token },
      })).toBeOK();
    } else await page.route('**/api/session', route => route.fulfill({ status: 503 }));

    const checked = page.waitForResponse('**/api/session');
    const reloaded = other && page.waitForEvent('load');
    await page.goBack();
    await checked;
    if (change === 'sign-out') {
      await expect(page.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
    } else {
      if (reloaded) await reloaded;
      await expect(page.getByLabel('First fixture player')).not.toBeChecked();
      await expect(page.getByText('Players (0)')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Remove Fixture Alpha' })).toHaveCount(0);
    }
    expect(posts).toEqual([]);
  });
}

test('returning to Manage Games as a regular member never replays an admin query', async ({ page }) => {
  const other = await otherLogin(page);
  await signIn(page, 'admin');
  await page.goto('/admin?section=games&tool=manage&appid=200');
  await page.getByRole('link', { name: 'Fixture Alpha' }).click();
  await expect(page.getByRole('link', { name: 'Back to Manage Games' })).toBeVisible();
  const searches = [];
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname === '/api/catalog' && url.searchParams.has('search')) searches.push(url.search);
  });
  await page.context().addCookies(other);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Administrator Access Required' })).toBeVisible();
  await expect(page.getByLabel('Game Name or App ID')).toHaveCount(0);
  expect(searches).toEqual([]);
});

for (const width of [375, 1280]) {
  test(`planner restores a private draft from two game visits at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    await signIn(page, 'member');
    const posts = [];
    page.on('request', req => {
      if (req.method() === 'POST' && req.url().includes('/api/party/')) posts.push(req);
    });
    await page.goto('/game-night');
    await selectPlayers(page);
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
