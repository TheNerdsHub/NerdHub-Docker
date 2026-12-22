import { expect, test } from '@playwright/test';
import { app, coverPng, firstSteamId, restrictNetwork, signIn } from './support.mjs';

test.use({ timezoneId: 'UTC' });
test.beforeEach(async ({ context }) => restrictNetwork(context));

test('an admin adds an emulated game and can open it from the default library', async ({ page }) => {
  const token = await signIn(page, 'admin');
  await page.goto('/admin');
  const form = page.getByRole('group', { name: 'Game information' });
  const title = 'Manual library fixture';
  await form.getByLabel('Game title').fill(title);
  await form.getByLabel('Platform').fill('Nintendo 64');
  await form.getByLabel('Description').fill('A game added from the admin page.');
  await form.getByLabel('Cover image').setInputFiles(coverPng);
  await form.getByRole('button', { name: 'Add owner' }).click();
  await form.getByRole('textbox', { name: 'Owner name', exact: true }).fill('Local fixture player');
  await form.getByLabel('Playtime in minutes').fill('75');
  expect(await form.evaluate(group =>
    group.scrollHeight <= group.clientHeight + 1 && group.scrollWidth <= group.clientWidth + 1)).toBe(true);
  const saved = page.waitForResponse(response => response.url().endsWith('/api/Games/manual') && response.request().method() === 'POST');
  await form.getByRole('button', { name: 'Add to library' }).click();
  const response = await saved;
  expect(response.status()).toBe(201);
  const { id } = await response.json();
  try {
    await expect(page.getByRole('link', { name: 'View game' })).toHaveAttribute('href', `/games/${id}`);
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
  await page.goto('/admin');
  await page.getByLabel('Library owner').selectOption(firstSteamId);
  await page.getByLabel('Library CSV').setInputFiles({
    name: 'playnite.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Name,Sources,Game Id,Time Played\nBrowser Playnite Fixture,GOG,browser-playnite-1,3600\nBrowser Playnite Fixtur,Epic,browser-playnite-2,600\n'),
  });
  await page.getByRole('button', { name: 'Import library', exact: true }).click();
  const catalog = async () => (await (await page.request.get('/api/catalog?search=Browser+Playnite')).json()).items;
  try {
    const review = page.getByRole('group', { name: 'Possible duplicates (1)' });
    await expect(review).toBeVisible();
    expect(await catalog()).toHaveLength(1);
    const confirm = page.getByRole('button', { name: 'Import checked games separately' });
    await expect(confirm).toBeDisabled();
    await review.getByRole('checkbox', { name: /Browser Playnite Fixtur/ }).check();
    await confirm.click();
    await expect(review).toHaveCount(0);
    expect(await catalog()).toHaveLength(2);
  } finally {
    for (const game of await catalog()) {
      const removed = await page.request.delete(`/api/Games/by-id/${game.id}`, { headers: { 'X-CSRF-TOKEN': token } });
      expect(removed.status()).toBe(204);
    }
  }
});

test('mobile navigation opens the filter sheet, restores filters, and toggles theme', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const openNav = page.getByRole('button', { name: 'Open navigation' });
  await openNav.click();
  await page.getByRole('button', { name: 'Use light theme' }).click();
  await expect(page.locator('html')).toHaveClass(/light/);
  await page.getByRole('button', { name: 'Use dark theme' }).click();
  await expect(page.locator('html')).not.toHaveClass(/light/);
  await page.getByRole('link', { name: 'Games', exact: true }).click();
  await expect(openNav).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('heading', { name: 'Game Library' }).filter({ visible: true })).toBeVisible();
  await expect(page.locator('main a[href="/games/200"]')).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 1200));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(500);
  await page.getByRole('button', { name: 'Back to top' }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await page.getByRole('button', { name: 'Filters and sort' }).click();
  const sheet = page.getByRole('dialog', { name: 'Filters & Sort' });
  await sheet.getByRole('button', { name: 'All Tags' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Action' }).click();
  await page.keyboard.press('Escape');
  await sheet.getByRole('button', { name: 'On Sale' }).click();
  await sheet.getByRole('button', { name: '2+ Owners' }).click();
  await sheet.getByRole('button', { name: 'Close' }).click();
  const fixture = page.locator('main a[href="/games/200"]');
  await expect(fixture).toBeVisible();
  await expect(page.locator('main a[href^="/games/"]')).toHaveCount(1);
  await page.reload();
  await expect(fixture).toBeVisible();
  await expect(page.locator('main a[href^="/games/"]')).toHaveCount(1);
});

test('game details show requirements, storefront links and expandable playtime, and owner links filter the library', async ({ page }) => {
  await page.goto('/games/200');
  await expect(page.getByRole('heading', { name: 'Fixture Alpha' })).toBeVisible();
  await expect(page.getByText('Fixture campaign overview')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'System Requirements' })).toBeVisible();
  await expect(page.getByText('8 GB RAM')).toBeVisible();
  await expect(page.getByText('64-bit Linux')).toBeVisible();
  for (const [name, href] of [
    ['Steam', 'https://store.steampowered.com/app/200'],
    ['SteamDB', 'https://steamdb.info/app/200'],
    ['ProtonDB', 'https://www.protondb.com/app/200'],
  ]) {
    await expect(page.getByRole('link', { name, exact: true })).toHaveAttribute('href', href);
  }
  await page.getByRole('button', { name: /^First fixture player/ }).click();
  await expect(page.getByRole('heading', { name: 'Platform breakdown' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Start metadata/ })).toHaveCount(0);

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
  await page.getByRole('button', { name: '1 selected', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: 'First fixture player', checked: true }).click();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(`${app}/games?page=1`);
  await expect(page.locator('main a[href="/games/201"]')).toBeVisible();

  await page.goto('/games/999');
  await expect(page.getByRole('heading', { name: 'Data Not Found' })).toBeVisible();
  await page.getByRole('link', { name: 'Abort & Return' }).click();
  await expect(page).toHaveURL(`${app}/games`);
});

test('home changes from sign-in prompt to daily quote and keeps configured community links after sign-out', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign in to see the quote' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Calendar/ })).toHaveAttribute('href', 'https://fixtures/calendar');
  await signIn(page, 'member');
  await expect(page.getByText(/Seed quote \d{2}/)).toBeVisible();
  await page.goto('/profile');
  await expect(page.getByText('member@example.test')).toBeVisible();
  const signedOut = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/session/logout');
  await page.getByRole('button', { name: 'Disconnect' }).click();
  expect((await signedOut).status()).toBe(200);
  await expect(page).toHaveURL(`${app}/`);
  await expect(page.getByRole('button', { name: 'Sign in to see the quote' })).toBeVisible();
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
  const sidebar = page.getByRole('complementary').filter({ has: page.getByRole('heading', { name: 'Quote Library' }) });
  await sidebar.getByRole('button', { name: 'All Quotees' }).click();
  const option = sidebar.getByRole('menuitemcheckbox', { name: longName });
  await expect(option).toBeVisible();
  const bounds = await sidebar.boundingBox();
  for (const control of [sidebar.getByRole('searchbox'), sidebar.getByRole('button', { name: 'All Quotees' }), option]) {
    const box = await control.boundingBox();
    expect(box.x).toBeGreaterThanOrEqual(bounds.x);
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  }
  expect(bounds.height).toBeLessThan(650);
  await option.click();
  await expect(option).toHaveAttribute('aria-checked', 'true');
});

test('quote date, person, and channel filters combine with paging and table sorting', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/quotes');
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(page).toHaveURL(`${app}/quotes?page=2`);
  await expect(page.getByText('Page 2 of 2')).toBeVisible();
  await page.getByRole('button', { name: 'All Quotees' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Alice' }).click();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(`${app}/quotes`);
  await page.getByRole('button', { name: 'All Channels' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'lounge' }).click();
  await page.keyboard.press('Escape');
  await page.getByLabel('From date').fill('2024-04-03');

  const dates = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/Quotes/page'
      && url.searchParams.get('persons') === 'Alice'
      && url.searchParams.get('channels') === 'lounge'
      && url.searchParams.get('from') === '2024-04-03T00:00:00.000Z'
      && url.searchParams.get('before') === '2024-04-04T00:00:00.000Z';
  });
  await page.getByLabel('Through date').fill('2024-04-03');
  await dates;
  const sidebar = page.getByRole('complementary').filter({ has: page.getByRole('heading', { name: 'Quote Library' }) });
  await expect(sidebar.getByText('26 Quotes', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Table' }).click();
  await expect(page).toHaveURL(`${app}/quotes?view=table`);
  await expect(page.getByRole('row').filter({ hasText: 'Seed quote 00' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Seed quote 01' })).toHaveCount(0);
  const sort = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === '/api/Quotes/page' && url.searchParams.get('sort') === 'submitter';
  });
  // The toolbar has both a grouping and a sorting control named Submitter.
  await page.getByRole('button', { name: 'Submitter', exact: true }).last().click();
  await sort;
  await page.getByRole('button', { name: 'Clear All Filters' }).click();
  await expect(sidebar.getByText(/^5[23] Quotes$/)).toBeVisible();
});

test('admin mapping, library selection and input validation work through the job queue', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin');
  await expect(page.getByRole('row').filter({ hasText: 'FirstPlayer' })).toBeVisible();
  await page.getByLabel('Steam ID', { exact: true }).fill('76561198000000083');
  await page.getByLabel('Username', { exact: true }).fill('BrowserMapper');
  await page.getByLabel('Nickname (optional)', { exact: true }).fill('Browser Mapped User');
  await page.getByRole('button', { name: 'Save account' }).click();
  await expect(page.getByRole('cell', { name: 'Browser Mapped User', exact: true })).toBeVisible();
  await expect(page.getByLabel('Steam ID', { exact: true })).toHaveValue('');
  await page.getByRole('button', { name: 'Select All' }).click();
  await page.getByRole('button', { name: /Use \d+ selected accounts? for library update/ }).click();
  const steam = page.getByLabel('Steam IDs (comma separated)', { exact: true });
  await expect(steam).toHaveValue(new RegExp(firstSteamId));
  await page.getByRole('button', { name: 'Clear All' }).click();
  await expect(page.getByRole('button', { name: /Use \d+ selected accounts? for library update/ })).toHaveCount(0);

  await steam.fill(firstSteamId);
  const apps = page.getByLabel('App IDs (optional, comma separated)', { exact: true });
  await apps.fill('200oops');
  await page.getByRole('button', { name: 'Update libraries' }).click();
  await expect(page.getByText(/App IDs must be positive whole numbers/)).toBeVisible();
  await apps.fill('200');
  const queued = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/update-jobs');
  await page.getByRole('button', { name: 'Update libraries' }).click();
  const receipt = await queued;
  expect(receipt.status()).toBe(202);
  expect(receipt.request().postDataJSON()).toMatchObject({
    kind: 'libraries', steamIds: [firstSteamId], appIds: [200],
  });
  await expect(page.getByText('Completed', { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
});

test('admin sees expired jobs, submits a scoped refresh, and sees a bulk refresh rejection', async ({ page }) => {
  await signIn(page, 'admin');
  await page.evaluate(() => localStorage.setItem('nerdhub-update-Manifests', JSON.stringify('expired-operation')));
  await page.goto('/admin');
  await expect(page.getByText('This update record has expired.')).toBeVisible();
  const manifests = page.getByRole('button', { name: 'Refresh all game details' });
  await expect(manifests).toBeEnabled();
  await page.route('**/api/update-jobs', async route => {
    expect(route.request().postDataJSON()).toMatchObject({ kind: 'metadata', appIds: [] });
    await route.fulfill({ status: 503, json: { message: 'Fixture queue unavailable' } });
  });
  await manifests.click();
  await expect(page.getByText('Fixture queue unavailable')).toBeVisible();
  await page.unroute('**/api/update-jobs');
  await page.goto('/games/200');
  const scoped = page.waitForResponse(response =>
    response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/update-jobs');
  await page.getByRole('button', { name: 'Start metadata for App 200' }).click();
  const receipt = await scoped;
  expect(receipt.status()).toBe(202);
  expect(receipt.request().postDataJSON()).toMatchObject({ kind: 'metadata', appIds: [200] });
  await expect(page.getByText('Completed', { exact: true })).toBeVisible({ timeout: 30_000 });
});

test('admins can exclude individual failed games before blacklisting', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin');
  await page.getByLabel('Steam IDs (comma separated)', { exact: true }).fill('76561198000000089');
  const sync = page.getByRole('button', { name: 'Update libraries' });
  await sync.click();
  await page.getByRole('button', { name: 'Review failed App IDs (2)' }).click({ timeout: 30000 });
  await page.getByRole('checkbox', { name: '780004' }).uncheck();
  await page.getByRole('button', { name: 'Add 1 to blacklist' }).click();
  await expect(page.getByText(/Added 1 to the blacklist/)).toBeVisible();
  await sync.click();
  await page.getByRole('button', { name: 'Review failed App IDs (1)' }).click({ timeout: 30000 });
  await expect(page.getByRole('checkbox', { name: '780004' })).toBeChecked();
  await page.getByRole('searchbox', { name: 'Search blacklist by App ID' }).fill('780003');
  await expect(page.getByRole('link', { name: 'Steam for App ID 780003' }))
    .toHaveAttribute('href', 'https://store.steampowered.com/app/780003/');
  await expect(page.getByRole('link', { name: 'SteamDB for App ID 780003' }))
    .toHaveAttribute('href', 'https://steamdb.info/app/780003/');
  const remove = page.getByRole('button', { name: 'Remove App ID 780003 from blacklist' });
  page.once('dialog', dialog => dialog.dismiss());
  await remove.click();
  await expect(remove).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await remove.click();
  await expect(page.getByText('App ID 780003 is no longer blacklisted.')).toBeVisible();
  await expect(remove).toHaveCount(0);
  await sync.click();
  await expect(page.getByRole('button', { name: 'Review failed App IDs (2)' })).toBeVisible({ timeout: 30000 });
});

test('blacklist search offers exact manual additions with confirmation', async ({ page }) => {
  await signIn(page, 'admin');
  await page.goto('/admin');
  const search = page.getByRole('searchbox', { name: 'Search blacklist by App ID' });
  const add = page.getByRole('button', { name: /^Add App ID/ });
  for (const value of ['', '0', '2.5', 'abc', '2147483648', '205']) {
    await search.fill(value);
    await expect(add).toHaveCount(0);
  }
  await search.fill('20');
  await expect(add).toHaveText('Add App ID 20 to blacklist');
  await expect(page.getByRole('button', { name: 'Remove App ID 205 from blacklist' })).toBeVisible();
  await search.fill('834450');
  await expect(page.getByRole('link', { name: 'SteamDB for App ID 834450' })).toBeVisible();
  page.once('dialog', dialog => dialog.dismiss());
  await add.click();
  await expect(add).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await add.click();
  const remove = page.getByRole('button', { name: 'Remove App ID 834450 from blacklist' });
  await expect(remove).toBeVisible();
  await expect(add).toHaveCount(0);
  page.once('dialog', dialog => dialog.accept());
  await remove.click();
  await expect(add).toBeVisible();
});
