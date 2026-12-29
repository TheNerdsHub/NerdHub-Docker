import { expect, test } from '@playwright/test';
import { app, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

async function selectPlayers(page) {
  await page.getByLabel('First fixture player').check();
  await page.getByLabel('Second fixture player').check();
}

async function center(link) {
  return link.evaluate(element => {
    element.scrollIntoView({ block: 'center', behavior: 'instant' });
    return window.scrollY;
  });
}

async function expectReturn(page, link, y) {
  await expect(link).toBeFocused();
  await expect(link).toBeInViewport();
  await expect.poll(async () => Math.abs(await page.evaluate(() => window.scrollY) - y)).toBeLessThan(3);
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

test('a later planner page flags both an unavailable pick and a changed pick before explicit saving', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await signIn(page, 'member');
  const { id } = await (await page.request.get('/api/Games/200')).json();
  const alpha = {
    id, name: 'Fixture Alpha', reason: 'Owners can join', owners: [], buyers: [], buyersNeeded: 0,
    mode: { unverified: false, minPlayers: 2, maxPlayers: 4, connection: 'Online', stores: ['Steam'] },
  };
  const earlier = Array.from({ length: 24 }, (_, i) => ({
    ...alpha, id: String(201 + i), name: i ? 'Earlier match ' + i : 'Fixture Alpine',
  }));
  const checks = [];
  const saves = [];
  await page.route('**/api/party/shortlists', route => {
    if (route.request().method() === 'POST') saves.push(route.request().postDataJSON());
    return route.fulfill({ json: { players: 2, items: saves.length ? [{ gameId: id, name: alpha.name }] : [] } });
  });
  await page.route('**/api/party/plan?*', route => {
    const current = Number(new URL(route.request().url()).searchParams.get('page'));
    const { checkPicks } = route.request().postDataJSON();
    checks.push({ current, checkPicks });
    const returning = checkPicks.includes(id);
    const updated = returning ? { ...alpha, reason: 'One owner can host' } : alpha;
    const available = returning ? [updated] : earlier;
    return route.fulfill({ json: {
      page: current, last: 2, total: 25, items: current === 1 ? earlier : [updated],
      checkedPicks: available.filter(item => checkPicks.includes(item.id)),
    } });
  });
  await page.goto('/game-night');
  await selectPlayers(page);
  await page.getByRole('button', { name: 'Find Games' }).click();
  const pick = name => page.getByRole('article').filter({ hasText: name }).getByRole('button', { name: 'Add to Shortlist' });
  await pick('Fixture Alpine').click();
  const pagination = page.getByRole('navigation', { name: 'Matches' });
  await pagination.getByRole('button', { name: 'Next' }).click();
  await pick('Fixture Alpha').click();
  const detail = page.getByRole('article').getByRole('link', { name: 'Fixture Alpha' });
  await detail.click();
  await page.getByRole('link', { name: 'Back to Game Night' }).click();
  await expect(detail).toBeFocused();
  await expect(pagination).toContainText('2 of 2');
  await expect(page.getByRole('heading', { name: '25 Matches for 2 Players' })).toBeVisible();
  await expect(page.getByText(/No longer available.*Fixture Alpine/)).toBeVisible();
  await expect(page.getByText(/Match details changed for Fixture Alpha/)).toBeVisible();
  await expect(page.getByRole('article')).toContainText('One owner can host');
  expect(checks).toEqual([
    { current: 1, checkPicks: [] }, { current: 2, checkPicks: ['201'] }, { current: 2, checkPicks: ['201', id] },
  ]);
  const save = page.getByRole('button', { name: 'Save Group Shortlist' });
  await expect(save).toBeDisabled();
  await page.getByRole('button', { name: 'Remove Fixture Alpine' }).click();
  await expect(save).toBeEnabled();
  expect(saves).toHaveLength(0);
  await save.click();
  await expect(page.getByText('Group shortlist saved.')).toBeVisible();
  await expect(page.getByText(/Match details changed/)).toHaveCount(0);
  expect(saves).toHaveLength(1);
  expect(saves[0]).toMatchObject({ games: [id], plan: { status: 'both', size: 2 } });
  expect(saves[0].plan).not.toHaveProperty('systems');
});

for (const width of [375, 1280]) {
  test(`planner restores the exact link when a match is also on a late group shortlist at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    await signIn(page, 'member');
    const { id } = await (await page.request.get('/api/Games/200')).json();
    const shortlist = { players: 2, items: [{ name: 'Fixture Alpha', gameId: id, note: 'Shared match' }] };
    let held;
    await page.route('**/api/party/shortlists', async route => {
      await held;
      await route.fulfill({ json: shortlist });
    });
    await page.route('**/api/catalog/owners', async route => {
      const owners = await (await route.fetch()).json();
      const extra = Array.from({ length: 10 }, (_, i) => ({ steamId: '7656119800000001' + i, username: 'Other player ' + i }));
      await route.fulfill({ json: [...owners, ...extra] });
    });
    await page.goto('/game-night');
    const shared = page.locator('.shortlist').getByRole('link', { name: 'Fixture Alpha' });
    const card = page.getByRole('article').getByRole('link', { name: 'Fixture Alpha' });
    const filter = page.getByLabel('Search Players');
    await filter.fill('First');
    await page.getByLabel('First fixture player').check();
    await filter.fill('Second');
    await page.getByLabel('Second fixture player').check();
    await expect(page.getByText('Players (2)')).toBeVisible();
    for (const origin of ['shared before searching', 'match', 'shared after searching']) {
      if (origin === 'match') await page.getByRole('button', { name: 'Find Games' }).click();
      const link = origin === 'match' ? card : shared;
      const y = await center(link);
      await link.click();
      let release;
      held = new Promise(resolve => { release = resolve; });
      try {
        await page.getByRole('link', { name: 'Back to Game Night' }).click();
        await expect(filter).toHaveValue('Second');
        await expect(page.getByText('Players (2)')).toBeVisible();
        if (origin !== 'shared before searching') await expect(card).toBeVisible();
      } finally { release(); }
      await expectReturn(page, link, y);
    }
  });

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
      await expect(card.getByRole('link', { name: 'Fixture Alpha' })).toBeFocused();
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
