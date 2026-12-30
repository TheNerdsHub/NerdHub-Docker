import { expect, test } from '@playwright/test';
import { answerConfirmation, app, coverPng, firstSteamId, secondSteamId, restrictNetwork, signIn } from './support.mjs';

test.use({ timezoneId: 'UTC' });
test.beforeEach(async ({ context }) => restrictNetwork(context));

test('an admin adds an emulated game and can open it from the default library', async ({ page }) => {
  const token = await signIn(page, 'admin');
  await page.goto('/admin?tool=add');
  const form = page.getByRole('group', { name: 'Game Information' });
  const title = 'Manual library fixture';
  await form.getByLabel('Game Title').fill(title);
  await form.getByLabel('Platform').fill('Nintendo 64');
  await form.getByLabel('Description').fill('A game added from the admin page.');
  await form.getByLabel('Cover Image').setInputFiles(coverPng);
  await form.getByRole('button', { name: 'Add Owner' }).click();
  await form.getByRole('textbox', { name: 'Owner Name', exact: true }).fill('Local fixture player');
  await form.getByLabel('Playtime in Minutes').fill('75');
  expect(await form.evaluate(group =>
    group.scrollHeight <= group.clientHeight + 1 && group.scrollWidth <= group.clientWidth + 1)).toBe(true);
  const saved = page.waitForResponse(response => response.url().endsWith('/api/Games/manual') && response.request().method() === 'POST');
  await form.getByRole('button', { name: 'Add to Library' }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const { id } = await response.json();
  try {
    await expect(page.getByRole('link', { name: 'View Game' })).toHaveAttribute('href', `/games/${id}`);
    await page.goto(`/games?q=${encodeURIComponent(title)}`);
    await page.getByRole('link', { name: new RegExp(title) }).click();
    await expect(page.getByRole('heading', { name: title })).toBeVisible();
    await expect(page.getByText('Nintendo 64', { exact: true })).toBeVisible();
    await expect(page.getByText('Local fixture player · 1h 15m')).toBeVisible();
    await expect(page.getByRole('img', { name: title })).toHaveJSProperty('naturalWidth', 2);
  } finally {
    const removed = await page.request.delete(`/api/Games/by-id/${id}`, { headers: { 'X-CSRF-TOKEN': token } });
    expect(removed.status()).toBe(204);
  }
});

test('Playnite duplicate review requires selecting a separate game', async ({ page }) => {
  const token = await signIn(page, 'admin');
  await page.goto('/admin?section=imports');
  await page.getByLabel('Library Owner').selectOption(firstSteamId);
  await page.getByLabel('Library CSV').setInputFiles({
    name: 'playnite.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Name,Sources,Game Id,Time Played\nBrowser Playnite Fixture,GOG,browser-playnite-1,3600\nBrowser Playnite Fixtur,Epic,browser-playnite-2,600\n'),
  });
  await page.getByRole('button', { name: 'Import Library', exact: true }).click();
  const catalog = async () => (await (await page.request.get('/api/catalog?search=Browser+Playnite')).json()).items;
  try {
    const review = page.getByRole('group', { name: 'Possible Duplicates (1)' });
    await expect(review).toBeVisible();
    await page.setViewportSize({ width: 320, height: 568 });
    expect(await review.evaluate(fieldset => fieldset.scrollWidth - fieldset.clientWidth)).toBeLessThanOrEqual(2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    expect(await catalog()).toHaveLength(1);
    const confirm = page.getByRole('button', { name: 'Import Checked Games Separately' });
    await expect(confirm).toBeDisabled();
    await review.getByRole('checkbox', { name: /Browser Playnite Fixtur/ }).check();
    await confirm.click();
    await expect(review).toHaveCount(0);
    expect(await catalog()).toHaveLength(2);
    await page.getByRole('link', { name: 'Review Likely Duplicates' }).click();
    await expect(page.getByRole('heading', { name: 'Likely Duplicate Games' })).toBeVisible();
  } finally {
    for (const game of await catalog()) {
      const removed = await page.request.delete(`/api/Games/by-id/${game.id}`, { headers: { 'X-CSRF-TOKEN': token } });
      expect(removed.status()).toBe(204);
    }
  }
});

test('metadata review blacklists an exact Playnite entry and advances to the next game', async ({ page }) => {
  const token = await signIn(page, 'admin');
  const headers = { 'X-CSRF-TOKEN': token };
  const importRows = async rows => {
    const response = await page.request.post('/api/Games/playnite', {
      headers,
      multipart: {
        steamId: firstSteamId,
        file: { name: 'review.csv', mimeType: 'text/csv', buffer: Buffer.from(`Name,Sources,Game Id\n${rows}`) },
      },
    });
    expect(response.status()).toBe(200);
    return response.json();
  };
  const title = 'A Metadata Review Blacklist Fixture';
  const next = 'B Metadata Review Next Fixture';
  const entries = async () => (await (await page.request.get('/api/Games/metadata/unlinked')).json()).items;
  let removedId;
  try {
    expect(await importRows(`${title},GOG,metadata-review-id\n${next},Epic,metadata-review-id\n`))
      .toMatchObject({ imported: 2 });
    removedId = (await entries()).find(game => game.name === title).id;
    await page.goto('/admin?tool=matches');
    await page.getByRole('button', { name: `Review Game for ${title}` }).click();
    await page.getByRole('button', { name: 'Blacklist and Delete', exact: true }).click();
    await answerConfirmation(page, 'No', /Blacklist and permanently delete “A Metadata Review Blacklist Fixture”/);
    await expect(page.getByRole('heading', { name: `Match ${title}` })).toBeVisible();
    await page.getByRole('button', { name: 'Blacklist and Delete', exact: true }).click();
    await answerConfirmation(page, 'Yes', /Blacklist and permanently delete “A Metadata Review Blacklist Fixture”/);
    await expect(page.getByRole('heading', { name: `Match ${next}` })).toBeVisible();
    await page.getByRole('link', { name: 'Blacklist', exact: true }).click();
    await expect(page.getByRole('heading', { name: /Non-Steam Blacklist/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Non-Steam Blacklist', exact: true }).click();
    await expect(page.getByRole('searchbox', { name: 'Search Blacklist by App ID' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: `Remove ${title} from Non-Steam Blacklist` })).toBeVisible();
    expect((await page.request.get(`/api/Games/by-id/${removedId}`)).status()).toBe(404);
    expect(await importRows('A Renamed Review Fixture,gog,metadata-review-id\n'))
      .toMatchObject({ imported: 0, blockedManualRows: 1 });
    expect((await entries()).some(game => game.name === next)).toBe(true);
    await page.getByRole('button', { name: `Remove ${title} from Non-Steam Blacklist` }).click();
    await answerConfirmation(page, 'Yes', /Allow “A Metadata Review Blacklist Fixture” to be added again/);
    await expect(page.getByRole('button', { name: `Remove ${title} from Non-Steam Blacklist` })).toHaveCount(0);
    expect(await importRows(`${title},GOG,metadata-review-id\n`)).toMatchObject({ imported: 1 });
  } finally {
    if (removedId) await page.request.delete(`/api/Games/metadata/manual-blacklist/${removedId}`, { headers });
    for (const game of (await entries()).filter(game => [title, next, 'A Renamed Review Fixture'].includes(game.name))) {
      await page.request.delete(`/api/Games/by-id/${game.id}`, { headers });
    }
  }
});

test('bulk Steam metadata refresh suggests only confirmed store failures for the blacklist', async ({ page }) => {
  const token = await signIn(page, 'admin');
  const headers = { 'X-CSRF-TOKEN': token };
  const ids = [780101, 780102, 780103, 780104];
  const pending = '/api/Games/metadata/pending-steam';
  try {
    const created = await page.request.post('/api/Games/playnite', {
      headers,
      multipart: {
        steamId: firstSteamId,
        file: {
          name: 'pending.csv', mimeType: 'text/csv',
          buffer: Buffer.from('Name,Sources,Game Id\nZZ Pending Metadata First,Steam,780101\nZZ Pending Metadata Second,Steam,780102\nZZ Unavailable Steam Fixture,Steam,780103\nZZ Incomplete Steam Response,Steam,780104\n'),
        },
      },
    });
    expect(created.status()).toBe(200);
    expect(await created.json()).toMatchObject({ imported: 4 });
    await page.goto('/admin?tool=matches');
    const review = page.getByRole('region', { name: /Games Without a Metadata Source/ });
    await expect(review.getByText(/Page 1 of/)).toBeVisible();
    await expect(review.getByText('Steam Sync Pending')).toHaveCount(0);
    await review.getByRole('button', { name: 'Select All Steam Pending' }).click();
    await expect(review.getByText('4 selected')).toBeVisible();
    const queued = page.waitForResponse(response => response.url().endsWith(pending) && response.request().method() === 'POST');
    await review.getByRole('button', { name: 'Refresh Selected Steam Metadata' }).click();
    const receipt = await queued;
    expect(receipt.status()).toBe(202);
    expect(receipt.request().postDataJSON()).toEqual(ids);
    await expect(review.getByText('4 games · 2 updated · 0 skipped · 2 failed')).toBeVisible({ timeout: 30_000 });
    const { operationId } = await receipt.json();
    const wrongApp = await page.request.post(`/api/update-jobs/${operationId}/blacklist`, { headers, data: [780104] });
    expect(wrongApp.status()).toBe(400);
    await review.getByRole('button', { name: 'Review Steam Lookup Failures (1)' }).click();
    const eligible = review.getByRole('checkbox', { name: '780103', exact: true });
    await expect(eligible).not.toBeChecked();
    await expect(review.getByRole('checkbox', { name: '780104', exact: true })).toHaveCount(0);
    await eligible.check();
    await review.getByRole('button', { name: 'Add 1 to Blacklist' }).click();
    await expect(review.getByText(/Added 1 to the blacklist/)).toBeVisible();
    expect(await (await page.request.get(pending)).json()).toEqual([780104]);
    expect((await page.request.get('/api/Games/780103')).status()).toBe(200);
    for (const id of ids.slice(0, 2)) {
      expect(await (await page.request.get(`/api/Games/${id}`)).json())
        .toMatchObject({ shortDescription: 'Metadata from the Steam fixture.' });
    }
  } finally {
    await page.request.delete('/api/Games/blacklist/780103', { headers });
    for (const id of ids) await page.request.delete(`/api/Games/${id}`, { headers });
  }
});

test('Steam review pre-fills the title and links only the confirmed match', async ({ page }) => {
  await signIn(page, 'admin');
  const first = '000000000000000000000081';
  const second = '000000000000000000000082';
  const games = [
    { id: first, name: 'Offline Racer', appid: null, canBlacklist: false },
    { id: second, name: 'Offline Runner', appid: null, canBlacklist: false },
  ];
  await page.route('**/api/Games/metadata/unlinked?*', async route => {
    const { searchParams } = new URL(route.request().url());
    if (searchParams.get('queue') !== 'igdb') return route.fallback();
    await route.fulfill({ json: { items: games, total: games.length, page: 1, lastPage: 1, igdbEnabled: true } });
  });
  await page.route(`**/api/Games/metadata/by-id/${first}/steam*`, async route => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ appId: 81, mergeExisting: false });
      games.shift();
      await route.fulfill({ status: 204 });
      return;
    }
    expect(new URL(route.request().url()).searchParams.get('title')).toBe('Offline Racer');
    await route.fulfill({ json: [
      { appId: 81, name: 'Offline Racer', inCatalog: false, similarity: 2 },
      { appId: 83, name: 'Offline Racer 2', inCatalog: true, similarity: 0 },
    ] });
  });
  await page.route(`**/api/Games/metadata/by-id/${second}/steam?*`, route => route.fulfill({ json: [] }));
  await page.goto('/admin?tool=matches');
  await page.getByRole('button', { name: 'Review Steam Matches' }).click();
  await expect(page.getByRole('heading', { name: 'Match Offline Racer', exact: true })).toBeVisible();
  await expect(page.getByLabel('Steam Title')).toHaveValue('Offline Racer');
  await expect(page.getByText('App 81 · Exact title')).toBeVisible();
  await page.getByRole('button', { name: 'Merge with Offline Racer 2' }).click();
  await answerConfirmation(page, 'No', /Merge “Offline Racer” into the existing Steam entry “Offline Racer 2”/);
  const linked = page.waitForResponse(response => response.url().endsWith(`/${first}/steam`) && response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Link Steam Match Offline Racer', exact: true }).click();
  expect((await linked).status()).toBe(204);
  await expect(page.getByRole('heading', { name: 'Match Offline Runner', exact: true })).toBeVisible();
  await expect(page.getByLabel('Steam Title')).toHaveValue('Offline Runner');
});

test('mobile navigation opens the filter sheet, restores filters, and toggles theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'member');
  await page.goto('/profile');
  await page.getByRole('checkbox', { name: 'Show Theme Switch in Navigation' }).check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(2);
  const openNav = page.getByRole('button', { name: 'Open Navigation' });
  const nav = page.locator('#site-nav');
  await openNav.click();
  await nav.getByRole('button', { name: 'Use Light Theme' }).click();
  await expect(page.locator('html')).toHaveClass(/light/);
  await nav.getByRole('button', { name: 'Use Dark Theme' }).click();
  await expect(page.locator('html')).not.toHaveClass(/light/);
  await page.getByRole('link', { name: 'Games', exact: true }).click();
  await expect(openNav).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('heading', { name: 'Game Library' }).filter({ visible: true })).toBeVisible();
  await expect(page.locator('main a[href="/games/200"]')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 1200));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  await page.getByRole('button', { name: 'Back to Top' }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.getByRole('button', { name: 'Filters and Sort' }).click();
  const sheet = page.getByRole('dialog', { name: 'Filters & Sort' });
  await sheet.getByRole('button', { name: 'All Tags' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Action' }).click();
  await page.keyboard.press('Escape');
  await sheet.getByRole('button', { name: 'On Sale' }).click();
  await sheet.getByRole('button', { name: '2+ Owners' }).click();
  await sheet.getByRole('button', { name: 'Close' }).click();
  const results = page.getByRole('region', { name: 'Game Results' });
  const fixture = results.locator('a[href="/games/200"]');
  await expect(fixture).toBeVisible();
  await expect(results.getByRole('article')).toHaveCount(1);
  await page.reload();
  await expect(fixture).toBeVisible();
  await expect(results.getByRole('article')).toHaveCount(1);
});

test('game details show requirements, storefront links and expandable playtime, and owner links filter the library', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/games/200');
  await expect(page.getByRole('heading', { name: 'Fixture Alpha' })).toBeVisible();
  await expect(page.getByText('Fixture campaign overview')).toBeVisible();
  await expect(page.getByText('A cooperative "hide & seek" game.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Game Notes' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'System Requirements' })).toBeVisible();
  await expect(page.getByText('8 GB RAM')).toBeVisible();
  await expect(page.getByText('64-bit Linux')).toBeVisible();
  for (const [name, href] of [
    ['Steam', 'https://store.steampowered.com/app/200'],
    ['SteamDB', 'https://steamdb.info/app/200'],
    ['ProtonDB', 'https://www.protondb.com/app/200'],
  ]) {
    await expect(page.getByRole('navigation', { name: 'Game Links' })
      .getByRole('link', { name, exact: true })).toHaveAttribute('href', href);
  }
  await page.getByRole('button', { name: /^First fixture player/ }).click();
  await expect(page.getByRole('heading', { name: 'Platform Breakdown' })).toBeVisible();
  await expect(page.locator('.platform-breakdown')).toContainText('Steam');
  await expect(page.locator('.platform-breakdown')).not.toContainText(/Windows|Linux|Offline/);
  await expect(page.getByRole('button', { name: /Start Metadata/ })).toHaveCount(0);

  await page.getByRole('button', { name: 'Actions for First fixture player' }).click();
  const filterRequest = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/catalog' && url.searchParams.get('owners') === firstSteamId;
  });
  await page.getByRole('menuitem', { name: 'Open Games Search' }).click();
  await filterRequest;
  await expect(page).toHaveURL(`${app}/games?owner=${firstSteamId}`);
  await expect(page.locator('main a[href="/games/200"]')).toBeVisible();
  await expect(page.locator('main a[href="/games/203"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Owners (1)', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'First fixture player', checked: true }).click();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(`${app}/games?page=1`);
  await expect(page.locator('main a[href="/games/201"]')).toBeVisible();

  await page.goto('/games/999');
  await expect(page.getByRole('heading', { name: 'Game Not Found' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to Games' }).click();
  await expect(page).toHaveURL(`${app}/games`);
});

test('home changes from sign-in prompt to daily quote and keeps configured community links after sign-out', async ({ page }) => {
  await page.goto('/');
  const guide = page.getByRole('link', { name: /Member Guide/ });
  await expect(page.getByRole('button', { name: 'Sign In to See the Quote' })).toBeVisible();
  await expect(guide).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Calendar/ })).toHaveAttribute('href', 'https://fixtures/calendar');
  await signIn(page, 'member');
  await expect(guide).toHaveAttribute('href', 'https://github.com/TheNerdsHub/NerdHub-Docker/wiki/Member-guide');
  await expect(guide).toHaveAttribute('rel', /noreferrer/);
  await expect(page.getByText(/Legacy archive|Bot-captured fixture|Seed quote \d{2}/)).toBeVisible();
  const response = await page.request.get('/api/Quotes/daily');
  await expect(response).toBeOK();
  const quote = await response.json();
  await expect(page.locator('.daily')).toContainText('Logged By: ' + quote.submitter);
  const timestamp = page.locator('.daily time');
  await expect(timestamp).toHaveAttribute('datetime', quote.timestamp);
  await expect(timestamp).toHaveText(/\d+\/\d+\/\d{4} \d+:\d{2} [AP]M/);
  if (quote.channelName) await expect(page.locator('.daily')).toContainText('#' + quote.channelName);
  await page.goto('/profile');
  await expect(page.getByText('member@example.test')).toBeVisible();
  const signedOut = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/session/logout');
  await page.getByRole('main').getByRole('button', { name: 'Sign Out', exact: true }).click();
  expect((await signedOut).status()).toBe(200);
  await expect(page).toHaveURL(`${app}/`);
  await expect(page.getByRole('button', { name: 'Sign In to See the Quote' })).toBeVisible();
  await expect(guide).toHaveCount(0);
  await expect(page.getByRole('link', { name: /Calendar/ })).toBeVisible();
});

test('quote controls and long facet labels stay inside the sidebar', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 650 });
  await signIn(page, 'member');
  const longName = 'LongDiscordDisplayName'.repeat(8);
  await page.route('**/api/Quotes/filters', route => route.fulfill({
    json: { persons: ['Alice', longName], submitters: [], channels: [] },
  }));
  await page.goto('/quotes');
  const sidebar = page.getByRole('complementary');
  await sidebar.getByRole('button', { name: 'All Quotees' }).click();
  const searchQuotees = sidebar.getByRole('searchbox', { name: 'Search Quotees', exact: true });
  await searchQuotees.fill('discorddisplayname');
  await expect(sidebar.getByRole('menuitemcheckbox', { name: 'Alice' })).toHaveCount(0);
  const option = sidebar.getByRole('menuitemcheckbox', { name: longName });
  await expect(option).toBeVisible();
  const bounds = await sidebar.boundingBox();
  for (const control of [sidebar.getByRole('searchbox', { name: 'Search Quotes', exact: true }), searchQuotees,
    sidebar.getByRole('button', { name: 'All Quotees' }), option]) {
    const box = await control.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(bounds.x);
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  }
  expect(bounds.height).toBeLessThan(650);
  await option.click();
  await expect(option).toHaveAttribute('aria-checked', 'true');
});

test('quote date, person, and channel filters combine with the full table and sorting', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/quotes');
  const initialCount = await page.getByText(/^(\d+)\/\1 Quotes$/).innerText();
  await page.getByRole('tab', { name: 'Table' }).click();
  await expect(page).toHaveURL(url => !url.searchParams.has('page') && url.searchParams.get('view') === 'table');
  await expect.poll(() => page.locator('tbody tr').count()).toBeGreaterThan(48);
  await expect(page.getByRole('button', { name: 'Next' })).toHaveCount(0);
  await page.getByRole('button', { name: 'All Quotees' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Alice' }).click();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(url => !url.searchParams.has('page') && url.searchParams.get('persons') === 'Alice');
  await page.getByRole('button', { name: 'All Channels' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'lounge' }).click();
  await page.keyboard.press('Escape');
  await page.getByLabel('From Date').fill('2024-04-03');

  const dates = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/Quotes/library'
      && url.searchParams.get('persons') === 'Alice'
      && url.searchParams.get('channels') === 'lounge'
      && url.searchParams.get('from') === '2024-04-03T00:00:00.000Z'
      && url.searchParams.get('before') === '2024-04-04T00:00:00.000Z';
  });
  await page.getByLabel('Through Date').fill('2024-04-03');
  await dates;
  await expect(page.getByText(`26/${initialCount.split('/')[1]}`, { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Table' }).click();
  await expect(page).toHaveURL(url => url.searchParams.get('view') === 'table'
    && url.searchParams.get('channels') === 'lounge' && url.searchParams.get('through') === '2024-04-03');
  await expect(page.getByRole('row').filter({ hasText: 'Seed quote 00' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Seed quote 01' })).toHaveCount(0);
  const sort = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/Quotes/library' && url.searchParams.get('sort') === 'submitter';
  });
  // The toolbar has both a grouping and a sorting control named Submitter.
  await page.getByRole('button', { name: 'Submitter', exact: true }).last().click();
  await sort;
  await page.getByRole('button', { name: 'Clear All Filters' }).click();
  await expect(page.getByText(initialCount, { exact: true })).toBeVisible();
});

test('admins can save and edit Discord-only members without adding them to Steam tools', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin?section=accounts');
  const steam = page.getByLabel('Steam ID', { exact: true });
  const discord = page.getByLabel('Discord ID', { exact: true });
  const save = page.getByRole('button', { name: 'Save Account' });
  const row = page.getByRole('row').filter({ hasText: 'DiscordWriter' });
  await expect(steam).toHaveJSProperty('required', false);
  await expect(discord).toHaveJSProperty('required', true);
  await page.getByLabel('Username', { exact: true }).fill('DiscordWriter');
  await discord.fill('1000000000000000095');
  await save.click();
  await expect(row).toContainText('Discord only');
  await expect(row.getByRole('checkbox')).toHaveCount(0);
  await row.getByRole('button', { name: 'Actions for DiscordWriter' }).click();
  await expect(row.getByRole('menuitem', { name: 'Copy Discord ID' })).toBeVisible();
  await expect(row.getByRole('menuitem', { name: /Steam ID|Games Search/ })).toHaveCount(0);
  await row.getByRole('button', { name: 'Edit DiscordWriter' }).click();
  await expect(steam).toBeEditable();
  await expect(discord).toHaveValue('1000000000000000095');
  await page.getByLabel('Nickname (Optional)').fill('Quote Writer');
  await save.click();
  await expect(row).toContainText('Quote Writer');
  await page.reload();
  await expect(row).toContainText('Quote Writer');
  await page.getByRole('button', { name: 'Select All', exact: true }).click();
  await page.getByRole('button', { name: /Use \d+ Selected Accounts? for Library Update/ }).click();
  const ids = await page.getByLabel('Steam IDs (Comma Separated)').inputValue();
  expect(ids.split(', ')).toEqual(expect.arrayContaining([firstSteamId, secondSteamId]));
  expect(ids.split(', ').every(id => /^\d{17}$/.test(id))).toBe(true);
  await page.goto('/admin?section=imports');
  const owners = page.getByLabel('Library Owner');
  await expect(owners.locator('option', { hasText: firstSteamId })).toHaveCount(1);
  await expect(owners.locator('option', { hasText: 'Quote Writer' })).toHaveCount(0);
});

test('admin mapping, library selection and input validation work through the job queue', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin?section=accounts');
  await expect(page.getByRole('row').filter({ hasText: 'FirstPlayer' })).toBeVisible();
  await page.getByLabel('Steam ID', { exact: true }).fill('76561198000000083');
  await page.getByLabel('Username', { exact: true }).fill('BrowserMapper');
  await page.getByLabel('Nickname (Optional)', { exact: true }).fill('Browser Mapped User');
  await page.getByRole('button', { name: 'Save Account' }).click();
  await expect(page.getByRole('cell', { name: 'Browser Mapped User', exact: true })).toBeVisible();
  await expect(page.getByLabel('Steam ID', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Select All', exact: true }).click();
  await page.getByRole('button', { name: /Use \d+ Selected Accounts? for Library Update/ }).click();
  const steam = page.getByLabel('Steam IDs (Comma Separated)', { exact: true });
  await expect(steam).toHaveValue(new RegExp(firstSteamId));
  await page.getByRole('button', { name: 'Clear All' }).click();
  await expect(page.getByRole('button', { name: /Use \d+ Selected Accounts? for Library Update/ })).toHaveCount(0);

  await steam.fill(firstSteamId);
  const apps = page.getByLabel('App IDs (Optional, Comma Separated)', { exact: true });
  await apps.fill('200oops');
  await page.getByRole('button', { name: 'Update Libraries' }).click();
  await expect(page.getByText(/App IDs must be positive whole numbers/)).toBeVisible();
  await apps.fill('200');
  const queued = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/update-jobs');
  await page.getByRole('button', { name: 'Update Libraries' }).click();
  const receipt = await queued;
  expect(receipt.status()).toBe(202);
  expect(receipt.request().postDataJSON()).toMatchObject({
    kind: 'libraries', steamIds: [firstSteamId], appIds: [200],
  });
  await expect(page.getByText('Completed', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
});

test('admins see expired jobs and refresh errors in maintenance, with no refresh control on game details', async ({ page }) => {
  await signIn(page, 'admin');
  await page.evaluate(() => localStorage.setItem('nerdhub-update-Manifests', JSON.stringify('expired-operation')));
  await page.goto('/admin?section=maintenance');
  await expect(page.getByText('This update record has expired.')).toBeVisible();
  const manifests = page.getByRole('button', { name: 'Refresh All Game Details' });
  await expect(manifests).toBeEnabled();
  await page.route('**/api/update-jobs', async route => {
    expect(route.request().postDataJSON()).toMatchObject({ kind: 'metadata', appIds: [] });
    await route.fulfill({ status: 503, json: { message: 'Fixture queue unavailable' } });
  });
  await manifests.click();
  await expect(page.getByText('Fixture queue unavailable')).toBeVisible();
  await page.unroute('**/api/update-jobs');
  await page.goto('/games/200');
  await expect(page.getByRole('button', { name: 'Edit Game', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Refresh Game Data' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Start Metadata for App/ })).toHaveCount(0);
});

test('admins can select only explicit Steam lookup failures for bulk blacklisting', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin?section=accounts');
  await page.getByLabel('Steam IDs (Comma Separated)', { exact: true }).fill('76561198000000089');
  const sync = page.getByRole('button', { name: 'Update Libraries' });
  await sync.click();
  await page.getByRole('button', { name: 'Review Steam Lookup Failures (2)' }).click({ timeout: 30000 });
  await expect(page.getByText(/Library games without a clear answer from Steam · 1/)).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '780005' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Add 0 to Blacklist' })).toBeDisabled();
  await page.getByRole('checkbox', { name: '780003' }).check();
  await page.getByRole('button', { name: 'Add 1 to Blacklist' }).click();
  await expect(page.getByText(/Added 1 to the blacklist/)).toBeVisible();
  await sync.click();
  await page.getByRole('button', { name: 'Review Steam Lookup Failures (1)' }).click({ timeout: 30000 });
  await expect(page.getByRole('checkbox', { name: '780004' })).not.toBeChecked();
  await page.goto('/admin?tool=blacklist');
  await page.getByRole('searchbox', { name: 'Search Blacklist by App ID' }).fill('780003');
  await expect(page.getByRole('link', { name: 'Steam for App ID 780003' }))
    .toHaveAttribute('href', 'https://store.steampowered.com/app/780003/');
  await expect(page.getByRole('link', { name: 'SteamDB for App ID 780003' }))
    .toHaveAttribute('href', 'https://steamdb.info/app/780003/');
  const remove = page.getByRole('button', { name: 'Remove App ID 780003 from Blacklist' });
  await remove.click();
  await answerConfirmation(page, 'No', /Remove App ID 780003 from the blacklist/);
  await expect(remove).toBeVisible();
  await remove.click();
  await answerConfirmation(page, 'Yes', /Remove App ID 780003 from the blacklist/);
  await expect(page.getByText('App ID 780003 is no longer blacklisted.')).toBeVisible();
  await expect(remove).toHaveCount(0);
  await page.goto('/admin?section=accounts');
  await page.getByLabel('Steam IDs (Comma Separated)', { exact: true }).fill('76561198000000089');
  await sync.click();
  await expect(page.getByRole('button', { name: 'Review Steam Lookup Failures (2)' })).toBeVisible({ timeout: 30000 });
});

test('blacklist search offers exact manual additions with confirmation', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin?tool=blacklist');
  const search = page.getByRole('searchbox', { name: 'Search Blacklist by App ID' });
  const add = page.getByRole('button', { name: /^Add App ID/ });
  for (const value of ['', '0', '2.5', 'abc', '2147483648', '205']) {
    await search.fill(value);
    await expect(add).toHaveCount(0);
  }
  await search.fill('20');
  await expect(add).toHaveText('Add App ID 20 to Blacklist');
  await expect(page.getByRole('button', { name: 'Remove App ID 205 from Blacklist' })).toBeVisible();
  await search.fill('834450');
  await expect(page.getByRole('link', { name: 'SteamDB for App ID 834450' })).toBeVisible();
  await add.click();
  await answerConfirmation(page, 'No', /Add App ID 834450 to the blacklist/);
  await expect(add).toBeVisible();
  await add.click();
  await answerConfirmation(page, 'Yes', /Add App ID 834450 to the blacklist/);
  const remove = page.getByRole('button', { name: 'Remove App ID 834450 from Blacklist' });
  await expect(remove).toBeVisible();
  await expect(add).toHaveCount(0);
  await remove.click();
  await answerConfirmation(page, 'Yes', /Remove App ID 834450 from the blacklist/);
  await expect(add).toBeVisible();
});

test('View All uses the catalog return underline and honors reduced motion', async ({ page }) => {
  await page.goto('/');
  const featured = page.locator('main a[href="/games/200"]');
  await expect(featured).toContainText('A cooperative "hide & seek" game.');
  const link = page.getByRole('link', { name: 'View All' });
  const style = target => target.evaluate(node => {
    const { transform, transitionDuration } = getComputedStyle(node, '::after');
    return { transform, transitionDuration };
  });
  await expect.poll(() => style(link)).toEqual({ transform: 'matrix(0, 0, 0, 1, 0, 0)', transitionDuration: '0.3s' });
  await link.hover();
  await expect.poll(async () => (await style(link)).transform).toBe('matrix(1, 0, 0, 1, 0, 0)');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(async () => (await style(link)).transitionDuration).toBe('0s');
  await link.click();
  await expect(page).toHaveURL(app + '/games');
});

test('game editor links accounts to stores, keeps notes optional and scopes Steam progress', async ({ page }) => {
  const token = await signIn(page, 'admin');
  const original = await (await page.request.get('/api/Games/202')).json();
  const path = '/api/Games/by-id/' + original.id + '/details';
  const editor = page.getByRole('region', { name: 'Edit Game Details' });
  const edit = page.getByRole('button', { name: 'Edit Game', exact: true });
  const save = editor.getByRole('button', { name: 'Save Changes' });
  const notes = page.getByRole('heading', { name: 'Game Notes' });
  const progress = page.locator('#achievements');
  const unavailable = progress.getByText(/Players with Unavailable Progress/);
  async function add(number, steamId, store) {
    await editor.getByRole('button', { name: 'Add Owner' }).click();
    await editor.getByRole('combobox', { name: 'Owner ' + number, exact: true }).selectOption(steamId);
    await editor.getByLabel('Ownership Platform ' + number).fill(store);
  }
  try {
    await page.setViewportSize({ width: 375, height: 840 });
    await page.goto('/games/202');
    await expect(notes).toHaveCount(0);
    await edit.click();
    await editor.getByText('Additional Owners', { exact: true }).click();
    await editor.getByLabel('Game Notes').fill('Use the community patch.');
    await add(1, firstSteamId, 'Steam');
    await add(2, secondSteamId, 'Epic Games Store');
    await expect(editor).toBeVisible();
    expect(await editor.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    await save.click();
    await expect(notes).toBeVisible();
    await expect(page.getByText('Use the community patch.')).toBeVisible();
    await expect(page.getByText('Second fixture player · Epic Games Store')).toBeVisible();
    await progress.scrollIntoViewIfNeeded();
    await expect(progress.getByRole('button', { name: /First fixture player.*0\/1 unlocked/ })).toBeVisible();
    await expect(unavailable).toHaveCount(0);
    const filtered = await page.request.get('/api/catalog', { params: { search: '202', owners: secondSteamId } });
    expect((await filtered.json()).items.map(item => item.id)).toContain(original.id);

    await page.reload();
    // Warm the progress panel before editing the same Steam app's owner list.
    await progress.scrollIntoViewIfNeeded();
    await expect(progress.getByRole('button', { name: /First fixture player.*0\/1 unlocked/ })).toBeVisible();
    await expect(unavailable).toHaveCount(0);
    await edit.click();
    await editor.getByText('Additional Owners', { exact: true }).click();
    await expect(editor.getByLabel('Ownership Platform 2')).toHaveValue('Epic Games Store');
    await add(3, secondSteamId, 'Steam');
    await editor.getByLabel('Game Notes').fill('   ');
    await save.click();
    await expect(editor).toHaveCount(0);
    await expect(notes).toHaveCount(0);
    await progress.scrollIntoViewIfNeeded();
    await expect(unavailable).toHaveText('Players with Unavailable Progress (1)');
    await unavailable.click();
    await expect(progress.locator('.unavailable-players')).toContainText('Second fixture player');
    await edit.click();
    await editor.getByText('Additional Owners', { exact: true }).click();
    await editor.getByRole('button', { name: 'Remove Owner 3' }).click();
    await editor.getByRole('button', { name: 'Remove Owner 2' }).click();
    await save.click();
    await expect(editor).toHaveCount(0);
    await progress.scrollIntoViewIfNeeded();
    await expect(progress.getByRole('button', { name: /First fixture player.*0\/1 unlocked/ })).toBeVisible();
    await expect(unavailable).toHaveCount(0);
    const final = await (await page.request.get('/api/Games/202')).json();
    expect(final.ownedBy.steamId).toEqual([firstSteamId]);
    expect(final.notes).toBeUndefined();
  } finally {
    const response = await page.request.post(path, {
      headers: { 'X-CSRF-TOKEN': token }, data: {
        expectedRevision: (await (await page.request.get('/api/Games/' + original.appid)).json()).editRevision,
        ownerLinks: original.ownerLinks ?? [], notes: original.notes ?? '' },
    });
    expect(response.status()).toBe(204);
    const facets = await page.request.get('/api/catalog/filters');
    expect(facets.status()).toBe(200);
    expect((await facets.json()).owners).toContain(firstSteamId);
  }
});

test('adding a second store to a Steam owner keeps the original copy and total playtime', async ({ page }) => {
  const token = await signIn(page, 'admin');
  const original = await (await page.request.get('/api/Games/200')).json();
  const path = '/api/Games/by-id/' + original.id + '/details';
  try {
    await page.goto('/games/200');
    await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
    const editor = page.getByRole('region', { name: 'Edit Game Details' });
    await editor.getByText('Additional Owners', { exact: true }).click();
    await editor.getByRole('button', { name: 'Add Owner' }).click();
    await editor.getByRole('combobox', { name: 'Owner 1', exact: true }).selectOption(firstSteamId);
    await expect(editor.getByText(/Currently linked on Steam/)).toContainText(firstSteamId);
    await editor.getByLabel('Ownership Platform 1').fill('GOG');
    const save = page.waitForRequest(request => request.url().endsWith(path) && request.method() === 'POST');
    await editor.getByRole('button', { name: 'Save Changes' }).click();
    expect((await save).postDataJSON()).toEqual({ expectedRevision: original.editRevision, ownerLinks: [{ steamId: firstSteamId, platform: 'GOG' }] });
    await expect(editor).toHaveCount(0);
    await page.getByRole('button', { name: /^First fixture player.*2h/ }).click();
    await expect(page.locator('.platform-breakdown .tag-list span')).toHaveText(['GOG', 'Steam']);
    const updated = await (await page.request.get('/api/Games/200')).json();
    expect(updated.totalPlaytimeMinutes).toBe(original.totalPlaytimeMinutes);
    expect(updated.ownedBy.steamId.sort()).toEqual(original.ownedBy.steamId.sort());
  } finally {
    const response = await page.request.post(path, {
      headers: { 'X-CSRF-TOKEN': token }, data: {
        expectedRevision: (await (await page.request.get('/api/Games/' + original.appid)).json()).editRevision,
        ownerLinks: original.ownerLinks ?? [] },
    });
    expect(response.status()).toBe(204);
  }
});

test('correcting a semifinal keeps the champion until the administrator confirms', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const created = await page.request.post('/api/brackets', { headers, data: {
    name: 'Correction fixture', size: 4, teams: ['A', 'B', 'C', 'D'], rounds: ['Semis', 'Final'],
  } });
  await expect(created).toBeOK();
  const { id } = await created.json();
  try {
    await page.goto('/brackets/' + id);
    const winner = number => page.getByLabel('Winner for Match ' + number);
    for (const [number, team] of [[1, 'A'], [2, 'C'], [3, 'A']]) {
      await winner(number).selectOption(team);
      await expect(winner(number)).toHaveValue(team);
    }
    await winner(1).selectOption('B');
    await answerConfirmation(page, 'No', /clear match 3/);
    await expect(winner(1)).toHaveValue('A');
    await expect(winner(3)).toHaveValue('A');
    await winner(1).selectOption('B');
    await answerConfirmation(page, 'Yes', /clear match 3/);
    await expect(winner(1)).toHaveValue('B');
    await expect(winner(3)).toHaveValue('');
  } finally {
    await page.request.delete('/api/brackets/' + id, { headers });
  }
});

test('brackets allow confirmed deletion of saved templates and masters and keep presets', async ({ page, browser }) => {
  await signIn(page, 'admin');
  await page.goto('/brackets');
  await expect(page.getByRole('heading', { name: 'Master Brackets' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Reusable Templates' })).toBeVisible();
  await page.getByRole('button', { name: 'New Template' }).click();
  await page.getByLabel('Template Name').fill('Weekend Draw');
  await page.getByLabel('Number of Entrants').fill('2');
  await page.getByRole('button', { name: 'Save Template' }).click();
  await page.getByRole('button', { name: /Weekend Draw.*Use Template/ }).click();
  await page.getByLabel('Bracket Name').fill('Weekend Final');
  await page.getByLabel('Enable Discord commands').check();
  await page.getByLabel('Teams or Players').fill('Team A\nTeam B');
  await page.getByRole('button', { name: 'Create Bracket' }).click();
  await expect(page.getByRole('heading', { name: 'Weekend Final' })).toBeVisible();
  await expect(page.getByText(/Discord enabled/)).toBeVisible();
  const member = await browser.newPage({ baseURL: app, ignoreHTTPSErrors: true });
  await restrictNetwork(member.context());
  await signIn(member, 'member');
  await member.goto('/brackets');
  await expect(member.getByRole('link', { name: /Weekend Final/ })).toBeVisible();
  await expect(member.getByRole('button', { name: /Delete|New Bracket/ })).toHaveCount(0);
  await member.getByRole('link', { name: /Weekend Final/ }).click();
  await member.getByRole('button', { name: 'My Picks' }).click();
  await member.getByRole('combobox', { name: 'Pick for Match 1' }).selectOption('Team A');
  await expect(member.getByText('Picks saved')).toBeVisible();
  await page.getByRole('link', { name: 'All Brackets' }).click();
  const master = page.getByRole('link', { name: /Weekend Final/ });
  const removeTemplate = page.getByRole('button', { name: 'Delete Template Weekend Draw' });
  const removeMaster = page.getByRole('button', { name: 'Delete Bracket Weekend Final' });
  await removeMaster.click();
  await answerConfirmation(page, 'No', /Delete “Weekend Final” and all its results and player picks/);
  await expect(master).toBeVisible();
  await removeTemplate.click();
  await answerConfirmation(page, 'Yes', /Delete the template “Weekend Draw”/);
  await expect(removeTemplate).toHaveCount(0);
  await expect(master).toBeVisible();
  await removeMaster.click();
  await answerConfirmation(page, 'Yes', /Delete “Weekend Final” and all its results and player picks/);
  await expect(master).toHaveCount(0);
  await member.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(member.getByRole('alert')).toHaveText('Bracket not found.');
  await expect(member.getByRole('heading', { name: 'Weekend Final' })).toHaveCount(0);
  await expect(member.getByRole('combobox', { name: 'Pick for Match 1' })).toHaveCount(0);
  await member.close();
  await expect(page.getByRole('button', { name: /4 Entrants .*Use Template/ }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Delete Template/ })).toHaveCount(0);
});

test('a Playnite reimport refreshes the grid and an already open game in other tabs', async ({ page, context }) => {
  const token = await signIn(page, 'admin');
  const initial = 'Clockwork Ferryman 410';
  const revised = 'Clockwork Ferryman 411';
  const imported = async title => {
    await page.getByLabel('Library Owner').selectOption(firstSteamId);
    await page.getByLabel('Library CSV').setInputFiles({
      name: 'refresh.csv', mimeType: 'text/csv',
      buffer: Buffer.from(`Name,Sources,Game Id\n${title},GOG,clockwork-410\n`),
    });
    await page.getByRole('button', { name: 'Import Library', exact: true }).click();
    await expect(page.getByText(/Processed 1 library/)).toBeVisible();
  };
  const grid = await context.newPage();
  await grid.goto('/games?q=Clockwork+Ferryman');
  await expect(grid.getByRole('article')).toHaveCount(0);
  await page.goto('/admin?section=imports');
  await imported(initial);
  const [game] = (await (await page.request.get('/api/catalog?search=Clockwork+Ferryman')).json()).items;
  try {
    await expect(grid.getByRole('heading', { name: initial })).toBeVisible();
    const detail = await context.newPage();
    await detail.goto('/games/' + game.id);
    await expect(detail.getByRole('heading', { name: initial })).toBeVisible();
    await imported(revised);
    await expect(grid.getByRole('heading', { name: revised })).toBeVisible();
    await expect(detail.getByRole('heading', { name: revised })).toBeVisible();
  } finally {
    expect((await page.request.delete('/api/Games/by-id/' + game.id, { headers: { 'X-CSRF-TOKEN': token } })).status()).toBe(204);
  }
});
