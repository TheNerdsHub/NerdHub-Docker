import { expect, test } from '@playwright/test';
import { app, firstSteamId, restrictNetwork, secondSteamId, signIn } from './support.mjs';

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
    let release;
    if (other) await page.context().addCookies(other);
    else if (change === 'sign-out') {
      await expect(await page.request.post('/api/session/logout', {
        headers: { 'X-CSRF-TOKEN': token },
      })).toBeOK();
    } else {
      const held = new Promise(resolve => { release = resolve; });
      await page.route('**/api/session', async route => {
        await held;
        await route.fulfill({ status: 503 });
      });
    }

    const checking = page.waitForRequest('**/api/session');
    const reloaded = page.waitForEvent('load');
    const back = page.goBack();
    await checking;
    if (release) {
      try { await expect(page.locator('.planner')).toHaveCount(0); }
      finally { release(); }
    }
    await Promise.all([back, reloaded]);
    if (!other) {
      await expect(page.getByRole('heading', { name: 'Sign In to Continue' })).toBeVisible();
      if (release) await expect(page.getByText('Sign-in is unavailable.')).toBeVisible();
      await expect(page.locator('.planner')).toHaveCount(0);
    } else {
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
  const { id: editionId } = await (await page.request.get('/api/Games/201')).json();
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
    return route.fulfill({ json: { players: 2, items: saves.length ? [{ gameId: editionId, name: alpha.name }] : [] } });
  });
  await page.route('**/api/party/plan?*', route => {
    const current = Number(new URL(route.request().url()).searchParams.get('page'));
    const { checkPicks } = route.request().postDataJSON();
    checks.push({ current, checkPicks });
    const returning = checkPicks.includes(id);
    const updated = { ...alpha, editionId, reason: returning ? 'One owner can host' : alpha.reason };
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
  await expect(page.getByRole('article').getByRole('link', { name: 'Fixture Alpine' }))
    .toHaveAttribute('href', '/games/201');
  await pick('Fixture Alpine').click();
  const pagination = page.getByRole('navigation', { name: 'Matches' });
  await pagination.getByRole('button', { name: 'Next' }).click();
  await pick('Fixture Alpha').click();
  const detail = page.getByRole('article').getByRole('link', { name: 'Fixture Alpha' });
  await expect(detail).toHaveAttribute('href', '/games/' + editionId);
  await detail.press('Enter');
  await expect(page).toHaveURL(app + '/games/' + editionId);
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
  await expect(page.locator('.shortlist').getByRole('link', { name: alpha.name }))
    .toHaveAttribute('href', '/games/' + editionId);
});

for (const width of [375, 1280]) {
  test(`renaming a catalog game across batches keeps the edited card visible at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
    const created = await page.request.post('/api/Games/manual', {
      headers, multipart: { Name: 'Local fixture 51 edited ' + width, Platform: 'Windows' },
    });
    await expect(created).toBeOK();
    const { id } = await created.json();
    try {
      await page.goto('/games?q=Local+fixture&sort=name&descending=false&hideNoPrice=false');
      const card = page.locator('.game-card a[href="/games/' + id + '"]');
      await page.locator('.load-zone').scrollIntoViewIfNeeded();
      await card.click();
      await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
      const title = 'Local fixture 01 now earlier ' + width;
      await page.getByLabel('Game Title', { exact: true }).fill(title);
      await page.getByRole('button', { name: 'Save Changes' }).click();
      await expect(page.getByRole('heading', { name: title })).toBeVisible();
      await page.getByRole('link', { name: 'Back to Catalog' }).click();
      await expect(card).toContainText(title);
      await expect(card).toBeFocused();
      await expect(card).toBeInViewport();
    } finally {
      await expect(await page.request.delete('/api/Games/by-id/' + id, { headers })).toBeOK();
    }
  });

  test(`Manage Games restores its scroll panel, moved titles and later pages at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
    const name = 'Local fixture 36 return ' + width;
    const created = await page.request.post('/api/Games/manual', {
      headers, multipart: { Name: name, Platform: 'Windows' },
    });
    await expect(created).toBeOK();
    const { id, editRevision } = await created.json();
    try {
      await page.goto('/admin?section=games&tool=manage');
      const search = page.getByLabel('Game Name or App ID');
      const results = page.locator('.manage > ul');
      const offset = () => results.evaluate(list => list.scrollTop);
      const result = title => results.getByRole('link', { name: title, exact: true });
      const back = page.getByRole('link', { name: 'Back to Manage Games' });
      await search.fill('Local fixture');
      await page.getByRole('button', { name: 'Search Catalog' }).click();
      const original = result(name);
      const y = await center(original);
      const top = await offset();
      expect(top).toBeGreaterThan(0);
      await original.click();
      await back.click();
      await expectReturn(page, original, y);
      expect(Math.abs(await offset() - top)).toBeLessThan(3);

      // An edit can move the same game out of the old scroll window.
      const renamed = 'Local fixture 01 renamed ' + width;
      await original.click();
      await expect(back).toBeVisible();
      await expect(await page.request.post(`/api/Games/by-id/${id}/title`, {
        headers, data: { name: renamed, expectedRevision: editRevision },
      })).toBeOK();
      await page.goBack();
      await expect(result(renamed)).toBeFocused();
      await expect(result(renamed)).toBeInViewport();
      expect(await offset()).toBeLessThan(top);
      await expect(original).toHaveCount(0);

      // When the title stops matching, keep the search, not the stale row.
      await result(renamed).click();
      await expect(back).toBeVisible();
      await expect(await page.request.post(`/api/Games/by-id/${id}/title`, {
        headers, data: { name: 'Outside the query ' + width, expectedRevision: editRevision + 1 },
      })).toBeOK();
      await back.click();
      await expect(search).toBeFocused();
      await expect(search).toHaveValue('Local fixture');
      await expect(result(renamed)).toHaveCount(0);

      await page.locator('.manage').getByRole('button', { name: 'Next' }).click();
      const later = result('Local fixture 50');
      const secondY = await center(later);
      await later.click();
      await back.click();
      await expectReturn(page, later, secondY);
      await expect(page.locator('.manage')).toContainText('Page 2');
      await expect(search).toHaveValue('Local fixture');
    } finally {
      await expect(await page.request.delete('/api/Games/by-id/' + id, { headers })).toBeOK();
    }
  });

  test(`Party Play status, Windows-only matches and mod restrictions survive Back at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
    const name = 'Shared Windows game ' + width;
    const created = await page.request.post('/api/Games/manual', { headers, multipart: {
      Name: name, Platform: 'Windows', 'Owners[0].SteamId': firstSteamId, 'Owners[1].SteamId': secondSteamId,
    } });
    await expect(created).toBeOK();
    const { id, editRevision } = await created.json();
    try {
      await page.goto('/game-night');
      await selectPlayers(page);
      const status = page.getByLabel('Party Play Status');
      const mods = page.getByRole('combobox', { name: 'Mods', exact: true });
      const search = async (expected, restriction = 'include') => {
        const pending = page.waitForResponse('**/api/party/plan?*');
        await page.getByRole('button', { name: 'Find Games' }).click();
        const response = await pending;
        const request = response.request().postDataJSON();
        expect(request).toMatchObject({ status: expected, mods: restriction, allowUnknown: false });
        expect(request).not.toHaveProperty('systems');
        const { total, items } = await response.json();
        await expect(page.locator('.results > h2')).toHaveText(`${total} ${total === 1 ? 'Match' : 'Matches'} for 2 Players`);
        await expect(page.getByRole('article')).toHaveCount(items.length);
        return items;
      };

      await expect(status).toHaveValue('both');
      await expect(page.getByText('Required Systems')).toHaveCount(0);
      await expect(page.getByLabel('Store or Platform')).toHaveAttribute('placeholder', 'Any');
      const mixed = await search('both');
      expect(mixed.find(item => item.id === id)?.mode.unverified).toBe(true);
      expect(mixed[0].mode.unverified).toBe(false);
      const firstUnverified = mixed.findIndex(item => item.mode.unverified);
      expect(mixed.slice(firstUnverified).every(item => item.mode.unverified)).toBe(true);
      const cards = page.getByRole('article');
      const names = await cards.getByRole('link').allTextContents();
      expect(names.indexOf('Fixture Alpha')).toBeGreaterThanOrEqual(0);
      expect(names.indexOf(name)).toBeGreaterThan(names.indexOf('Fixture Alpha'));

      // Existing API clients may still request native systems or submit a
      // stale unverified status with a mod restriction. Validate off-page
      // checks against those requirements, not just the visible cards.
      const plan = { players: [firstSteamId, secondSteamId], size: 2, status: 'unverified' };
      const checked = async overrides => {
        const response = await page.request.post('/api/party/plan', {
          headers, data: { ...plan, ...overrides, checkPicks: [id] },
        });
        await expect(response).toBeOK();
        return (await response.json()).checkedPicks.map(item => item.id);
      };
      expect(await checked({ systems: ['Windows'] })).toEqual([id]);
      expect(await checked({ systems: ['Linux'] })).toEqual([]);
      expect(await checked({ mods: 'off' })).toEqual([]);
      const rejected = await page.request.post('/api/party/shortlists', {
        headers, data: { plan: { ...plan, status: 'confirmed' }, games: [id] },
      });
      expect(rejected.status()).toBe(409);
      await status.selectOption('unverified');
      expect((await search('unverified')).every(item => item.mode.unverified)).toBe(true);
      await expect(cards.filter({ hasText: name })).toBeVisible();

      for (const restriction of ['only', 'off']) {
        await mods.selectOption(restriction);
        await expect(status).toBeDisabled();
        await expect(status).toHaveValue('confirmed');
        await expect(page.getByText('Only confirmed games have information about mods.')).toBeVisible();
        const matches = await search('confirmed', restriction);
        expect(matches.every(item => !item.mode.unverified && !!item.mode.mod === (restriction === 'only'))).toBe(true);
        if (!matches.length) await expect(page.getByText(/No confirmed modes match/)).toBeVisible();
      }
      const link = cards.getByRole('link', { name: 'Fixture Alpha' });
      await link.click();
      await page.getByRole('link', { name: 'Back to Game Night' }).click();
      await expect(link).toBeFocused();
      await expect(mods).toHaveValue('off');
      await expect(status).toBeDisabled();
      await expect(status).toHaveValue('confirmed');
      await mods.selectOption('include');
      await expect(status).toBeEnabled();
      await expect(status).toHaveValue('unverified');
      await expect(await page.request.post(`/api/Games/by-id/${id}/party-play`, {
        headers, data: { expectedRevision: editRevision, partyPlay: { solo: true, singleCopy: false } },
      })).toBeOK();
      expect((await search('unverified')).some(item => item.id === id)).toBe(false);
      await status.selectOption('confirmed');
      expect((await search('confirmed')).every(item => !item.mode.unverified)).toBe(true);
    } finally {
      await expect(await page.request.delete('/api/Games/by-id/' + id, { headers })).toBeOK();
    }
  });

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
      // Exercise player search even in isolation. A full API run can already
      // have registered some of these accounts, which must stay unique.
      const ids = new Set(owners.map(owner => owner.steamId));
      const extra = Array.from({ length: 10 }, (_, i) => ({ steamId: '7656119800000001' + i, username: 'Other player ' + i }))
        .filter(owner => !ids.has(owner.steamId));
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
    await page.goForward();
    await expect(page.getByRole('link', { name: 'Back to Game Night' })).toBeVisible();
    await page.goBack();
    await expect(card.getByRole('link', { name: 'Fixture Alpha' })).toBeFocused();
    await expect(page.getByRole('button', { name: 'Remove Fixture Alpha' })).toBeVisible();
    expect(posts).toHaveLength(4);
    for (const req of posts) {
      expect(req.url()).toContain('/plan?');
      expect(req.postDataJSON()).not.toHaveProperty('systems');
    }
    for (const req of posts.slice(1)) expect(req.postDataJSON().checkPicks).toHaveLength(1);
  });

  test(`direct achievement links and later catalog batches return in one action at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    await page.route('**/api/steam/games/200/achievements', route =>
      route.fulfill({ json: [{ id: '1', name: 'A first step', hidden: false }] }));
    await page.goto('/games/200#achievements');
    await expect(page.locator('#achievements')).toBeInViewport();
    const back = page.getByRole('link', { name: 'Back to Catalog' });
    await expect(back).toHaveAttribute('href', '/games');
    await back.click();
    await expect(page).toHaveURL(app + '/games');

    // Reverse name order puts Alpha behind the 51 Local fixture titles.
    await page.goto('/games?q=fixture&sort=name&descending=true&hideNoPrice=false');
    const card = page.locator('.game-card a[href="/games/200"]');
    await expect(page.locator('.game-card')).toHaveCount(48);
    await expect(card).toHaveCount(0);
    await page.locator('.load-zone').scrollIntoViewIfNeeded();
    const y = await center(card);
    expect(y).toBeGreaterThan(667);
    const origin = new URL(page.url());
    await card.click();
    await page.getByRole('link', { name: 'Achievements', exact: true }).click();
    await expect(page).toHaveURL(/#achievements$/);
    await expect(page.locator('#achievements')).toBeInViewport();
    await expect(back).toHaveAttribute('href', origin.pathname + origin.search);
    const [newTab] = await Promise.all([
      page.context().waitForEvent('page'), back.click({ modifiers: ['ControlOrMeta'] }),
    ]);
    await expect(newTab).toHaveURL(origin.href);
    await newTab.close();
    await expect(page).toHaveURL(/\/games\/200#achievements$/);
    await back.click();
    await expect(page).toHaveURL(origin.href);
    await expectReturn(page, card, y);
    await expect(card).toHaveCount(1);
    await page.goForward();
    await expect(page).toHaveURL(/\/games\/200#achievements$/);
    await expect(back).toHaveAttribute('href', origin.pathname + origin.search);
    await page.goBack();
    await expectReturn(page, card, y);
  });

  test(`a duplicate wishlist row cannot displace the selected account or its filters at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    await signIn(page, 'member');
    const endpoint = '/api/steam/wishlists?steamId=' + secondSteamId;
    const response = await page.request.get(endpoint);
    await expect(response).toBeOK();
    const selected = await response.json();
    expect(selected.items).toMatchObject([{ appId: 200, name: 'Fixture Alpha', priority: 1 }]);
    // The seeded account has duplicates. New servers normalize the response.
    // Also exercise the new frontend against an older, unsorted response.
    const duplicate = { ...selected.items[0], priority: 20, name: 'Lower-priority duplicate' };
    await page.route('**' + endpoint, route =>
      route.fulfill({ json: { ...selected, items: [duplicate, ...selected.items] } }));
    await page.goto('/wishlists');
    const account = page.getByLabel('Linked Account');
    await account.selectOption(secondSteamId);
    const item = page.getByRole('table').getByRole('link', { name: 'Fixture Alpha' });
    await expect(page.getByText('1 item', { exact: true })).toBeVisible();
    await expect(item).toHaveCount(1);
    await item.click();
    await expect(page.getByRole('link', { name: 'Back to Wishlists' })).toBeVisible();
    await page.goBack();
    await expect(account).toHaveValue(secondSteamId);
    await expect(item).toBeFocused();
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
    await page.getByRole('button', { name: 'By Account' }).click();
    await expect(account).toHaveValue(secondSteamId);
  });

  test(`a later Deals & Overlap page restores all filters, scroll and focus at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    await signIn(page, 'member');
    const queries = [];
    let held;
    await page.route('**/api/wishlist-deals/alerts', async route => {
      await held;
      await route.continue();
    });
    await page.route('**/api/wishlist-deals?*', route => {
      const query = Object.fromEntries(new URL(route.request().url()).searchParams);
      queries.push(query);
      const items = Array.from({ length: 12 }, (_, index) => ({
        appId: 1000 + index, name: 'Fixture deal ' + index, inCatalog: true, interested: ['First', 'Second'],
        offers: [{ offer: { store: 'Steam', status: 'free', current: true }, compatible: true }],
      }));
      if (query.page === '2') Object.assign(items.at(-1), { appId: 200, name: 'Fixture Alpha' });
      return route.fulfill({ json: { items, stores: ['Steam'], total: 24, pageSize: 12, country: 'us', currency: 'USD' } });
    });
    await page.goto('/wishlists');
    await page.getByRole('button', { name: 'Deals & Overlap' }).click();
    const store = page.getByRole('combobox', { name: 'Store', exact: true });
    const shared = page.getByLabel('Two or More People');
    const sales = page.getByLabel('On Sale or Free');
    const search = page.getByPlaceholder('Search Wishlists');
    await store.selectOption('Steam');
    await shared.check();
    await sales.check();
    await search.fill('Fixture');
    await page.getByRole('button', { name: 'Next' }).click();
    const link = page.getByRole('link', { name: 'Fixture Alpha' });
    const target = page.getByRole('article').filter({ hasText: 'Fixture Alpha' })
      .getByRole('button', { name: /^(Set Target Price|Edit Target)/ });
    await expect(target).toBeVisible();
    const y = await center(link);
    expect(y).toBeGreaterThan(0);
    await link.click();
    let release;
    held = new Promise(resolve => { release = resolve; });
    try {
      await page.getByRole('link', { name: 'Back to Wishlists' }).click();
      await expect(link).toBeVisible();
      await expect(target).toHaveCount(0);
      // Allow the shorter cards to paint before the target buttons arrive.
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    } finally { release(); }
    await expect(target).toBeVisible();
    await expectReturn(page, link, y);
    await expect(page.getByText('Page 2 of 2')).toBeVisible();
    await expect(store).toHaveValue('Steam');
    await expect(shared).toBeChecked();
    await expect(sales).toBeChecked();
    await expect(search).toHaveValue('Fixture');
    expect(queries.at(-1)).toMatchObject({ search: 'Fixture', store: 'Steam', shared: 'true', sales: 'true', page: '2' });
  });
}

test('Manage Games returns to current results when edits remove the entire last page', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin?section=games&tool=manage');
  const search = page.getByLabel('Game Name or App ID');
  await search.fill('Local fixture');
  await page.getByRole('button', { name: 'Search Catalog' }).click();
  await page.locator('.manage').getByRole('button', { name: 'Next' }).click();
  await page.getByRole('link', { name: 'Local fixture 50' }).click();
  await page.route('**/api/catalog?*', async route => {
    const query = new URL(route.request().url()).searchParams;
    if (query.get('search') !== 'Local fixture') return route.continue();
    const items = query.get('page') === '1' ? (await (await route.fetch()).json()).items : [];
    await route.fulfill({ json: { items, hasMore: false, total: null } });
  });
  await page.getByRole('link', { name: 'Back to Manage Games' }).click();
  await expect(search).toHaveValue('Local fixture');
  await expect(search).toBeFocused();
  await expect(page.getByText('Results changed. Showing the first page.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Local fixture 00' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Local fixture 50' })).toHaveCount(0);
});
