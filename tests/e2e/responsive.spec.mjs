import { test, expect } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { answerConfirmation, restrictNetwork, signIn } from './support.mjs';

const sizes = [
  [320, 568, 1], [390, 844, 1], [600, 900, 2], [768, 1024, 2], [820, 1180, 2],
  [1024, 1366, 2], [1024, 768, 4], [1280, 800, 4], [1440, 900, 6],
  [1919, 1080, 6], [1920, 1080, 6], [2560, 1440, 6],
];
const root = '/artifacts/layouts';
test.beforeEach(async ({ context }) => {
  await restrictNetwork(context);
  await mkdir(root, { recursive: true });
});

async function check(page, name, width, height, columns) {
  await page.setViewportSize({ width, height });
  // WebKit can exclude the vertical scrollbar from the width used by media queries.
  const scrollbar = await page.evaluate(() =>
    matchMedia(`(width: ${innerWidth}px)`).matches ? 0 : innerWidth - document.documentElement.clientWidth);
  if (scrollbar) await page.setViewportSize({ width: width + scrollbar, height });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const result = await page.evaluate(() => ({
    width: matchMedia(`(width: ${innerWidth}px)`).matches ? innerWidth : document.documentElement.clientWidth,
    height: innerHeight,
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    margins: [...document.querySelectorAll('.site-bar, main, main .profile')].map(el => {
      const { left, right } = el.getBoundingClientRect();
      return [left, document.documentElement.clientWidth - right];
    }),
    clipped: [...document.querySelectorAll('.panel,.game-card,.table-wrap,fieldset,legend,button,.section-heading,h1,h2,.library-results,main nav')]
      .filter(el => el.clientWidth > 0 && el.scrollWidth - el.clientWidth > 2)
      .map(el => [el.className, el.innerText.slice(0, 50), el.scrollWidth, el.clientWidth]),
    columns: document.querySelector('.games-grid, .quote-grid') ?
      getComputedStyle(document.querySelector('.games-grid, .quote-grid')).gridTemplateColumns.split(' ').length : null,
    cardWidth: document.querySelector('.game-card')?.getBoundingClientRect().width,
    body: getComputedStyle(document.body).fontSize,
    title: getComputedStyle(document.querySelector('h1')).fontSize,
  }));
  await page.screenshot({ path: `${root}/${name}-${width}x${height}.png`, animations: 'disabled' });
  const label = `${name} at ${width}×${height}`;
  expect.soft(result.overflow, label).toBeLessThanOrEqual(1);
  expect.soft(result.clipped, label).toEqual([]);
  expect.soft(result.body).toBe('16px');
  if (columns) expect.soft(result.columns, label).toBe(columns);
  if (width >= 1920 || columns) {
    const margin = width >= 1920 ? 64 : 16;
    const edges = [margin, margin];
    expect.soft(result.margins, label).toEqual(name === 'profile' ? [edges, edges, edges] : [edges, edges]);
  }
  return result;
}

test('responsive grid, long names, populated account and quote tables, profile and empty states', async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, 'admin');
  const long = 'GameTitleWithoutSpacesForTestingNarrowScreens';
  const metrics = {};
  await page.route('**/api/catalog?*', async route => {
    const response = await route.fetch();
    const json = await response.json();
    if (json.items.length) Object.assign(json.items[0], { name: long,
      manualOwnerNames: ['VeryLongOwnerNameWithoutSpacesAndWithNoInitials', 'Owner 2', 'Owner 3', 'Owner 4', 'Owner 5'] });
    await route.fulfill({ response, json });
  });
  await page.route('**/api/Games/200', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), name: long } });
  });
  const adminLoads = [];
  page.on('request', request => {
    if (new URL(page.url()).pathname === '/admin') adminLoads.push(new URL(request.url()).pathname);
  });
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: 'Manage Games' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(adminLoads.filter(path => path.startsWith('/api/') && !['/api/session', '/api/Games/providers'].includes(path))).toEqual([]);
  await page.getByRole('link', { name: 'Add Game' }).click();
  await expect(page.locator('option[value=igdb]')).toHaveJSProperty('disabled', true);
  await expect(page.getByText(/IGDB lookup needs/)).toBeVisible();
  await page.goto('/games?page=1');
  const cards = page.locator('.games-grid .game-card');
  await expect(cards).toHaveCount(48);
  await expect(cards.first().getByRole('heading', { name: long })).toBeVisible();
  await cards.first().locator('summary').click();
  await expect(cards.first().getByText('VeryLongOwnerNameWithoutSpacesAndWithNoInitials')).toBeVisible();
  metrics.games = [];
  for (const [width, height, columns] of sizes) {
    metrics.games.push(await check(page, 'games', width, height, columns));
    if (width >= 768) {
      await page.getByRole('button', { name: 'Collapse Filters' }).click();
      await expect.poll(() => page.locator('.games-grid').evaluate(el =>
        getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(columns);
      await page.getByRole('button', { name: 'Expand Filters' }).click();
    }
  }
  await page.goto('/quotes');
  await expect(page.locator('.quote-grid article').first()).toBeVisible();
  metrics.quoteGrid = [];
  for (const [width, height, columns] of sizes) {
    metrics.quoteGrid.push(await check(page, 'quote-grid', width, height, columns));
  }
  const cardWidth = width => metrics.games.find(size => size.width === width).cardWidth;
  expect(cardWidth(1920)).toBeGreaterThan(cardWidth(1440));
  expect(cardWidth(2560)).toBeGreaterThan(cardWidth(1920));
  for (const [name, path, ready] of [
    ['detail', '/games/200', () => page.getByRole('heading', { name: long })],
    ['accounts', '/admin?section=accounts', () => page.getByRole('button', { name: 'Edit First fixture player' })],
    ['quotes', '/quotes?view=table', () => page.getByRole('table').first()],
    ['empty', '/games?q=nevermatchesXYZ&categories=missing', () => page.getByRole('button', { name: 'Reset Filters' })],
    ['profile', '/profile', () => page.getByRole('button', { name: 'Edit Profile' })],
  ]) {
    await page.goto(path);
    await expect(ready()).toBeVisible();
    if (name === 'quotes') {
      await expect(page.getByRole('button', { name: 'Delete Quote' })).toHaveCount(0);
      await check(page, 'quote-reading', 390, 844);
      await check(page, 'quote-reading', 1440, 900);
    }
    if (name === 'profile' || name === 'quotes') await page.getByRole('button', { name: /^Edit (Profile|Quotes)$/ }).click();
    if (name === 'accounts') await page.locator('summary').filter({ hasText: 'Account IDs' }).first().click();
    metrics[name] = [];
    for (const [width, height] of sizes) metrics[name].push(await check(page, name, width, height));
  }
  await writeFile(root + '/measurements.json', JSON.stringify(metrics, null, 2));
});

test('wide desktop pages align their header and content at both edges', async ({ page }) => {
  await signIn(page, 'admin');
  for (const [name, path] of [['home', '/'], ['game-night', '/game-night'], ['wishlists', '/wishlists'], ['brackets', '/brackets']]) {
    await page.goto(path);
    await expect(page.locator('main h1')).toBeVisible();
    if (name === 'home') {
      // The shell is prerendered. Both panels change the height and can
      // introduce a scrollbar after WebKit has measured the media width.
      await expect(page.locator('.featured .game-card').first()).toBeVisible();
      await expect(page.locator('.daily blockquote')).toBeVisible();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
    }
    await check(page, name, 1920, 1080);
    await check(page, name, 2560, 1440);
  }
});

test('owner and shared facet triggers retain highlight after close, Back, reload and reset', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/games?page=1');
  await expect(page.locator('.games-grid .game-card')).toHaveCount(48);
  for (const [width, height, columns] of sizes) {
    await check(page, 'catalog', width, height, columns);
  }
  const control = name => page.getByRole('button', { name, exact: true });
  await control('All Owners').click();
  const searchOwners = page.getByRole('searchbox', { name: 'Search Owners', exact: true });
  await expect(searchOwners).toBeFocused();
  await searchOwners.fill('NoSuchOwner');
  await expect(page.getByText('No matching options.')).toBeVisible();
  await searchOwners.fill('FIRST');
  const first = page.getByRole('menuitemcheckbox', { name: 'First fixture player' });
  await expect(page.getByRole('menuitemcheckbox', { name: 'Second fixture player' })).toHaveCount(0);
  await searchOwners.press('ArrowDown');
  await expect(first).toBeFocused();
  await first.press('Enter');
  await expect(first).toHaveAttribute('aria-checked', 'true');
  await searchOwners.fill('SECOND');
  await page.getByRole('menuitemcheckbox', { name: 'Second fixture player' }).click();
  await searchOwners.clear();
  await expect(first).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
  await expect(control('Owners (2)')).toBeFocused();
  await control('All Tags').click();
  await page.getByRole('menuitemcheckbox', { name: 'Action' }).click();
  await page.keyboard.press('Escape');
  await expect(control('Owners (2)')).toHaveAttribute('data-active', 'true');
  await expect(control('Tags (1)')).toHaveAttribute('data-active', 'true');
  await expect(page).toHaveURL(url => url.searchParams.has('genres') && url.searchParams.getAll('owners').length === 2);
  const saved = page.url();
  await expect(page.locator('.games-grid a[href="/games/200"]')).toBeVisible();
  await check(page, 'active', 1440, 900, 6);
  await page.locator('.games-grid a[href="/games/200"]').click();
  await expect(page.getByRole('heading', { name: 'Fixture Alpha', level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(saved);
  await page.goto('/games');
  await expect(control('Owners (2)')).toHaveAttribute('aria-expanded', 'false');
  await control('Second fixture player ×').click();
  await control('First fixture player ×').click();
  await expect(control('All Owners')).toHaveAttribute('data-active', 'false');
  await expect(control('Tags (1)')).toHaveAttribute('data-active', 'true');
  await control('Clear Filters').click();
  await expect(control('Hide Unpriced Steam Games')).toHaveAttribute('aria-pressed', 'false');
  await page.goto('/games?page=9999');
  await control('Last Page').click();
  await expect(page.locator('.game-card').first()).toBeVisible();
  await control('First Page').click();
  await expect(page.locator('.game-card')).toHaveCount(48);
});

test('quote edit controls and the speaker merge dialog fit narrow and wide layouts', async ({ page }) => {
  await signIn(page, 'admin');
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/quotes?persons=Alice');
  await page.getByRole('button', { name: 'Edit Quotes', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Select All Visible', exact: true })).toBeEnabled();
  const selectAll = page.getByRole('button', { name: 'Select All By Alice', exact: true });
  await expect(selectAll).toHaveText('Select All By Alice');
  await selectAll.click();
  const archive = page.getByRole('button', { name: 'Archive Selected', exact: true });
  await expect(archive).toBeEnabled();
  await expect(archive).toHaveText('Archive Selected');
  await check(page, 'quote-edit', 320, 568, 1);
  await check(page, 'quote-edit', 1280, 800, 4);
  await page.getByRole('button', { name: 'Merge Speakers', exact: true }).click();
  await page.getByLabel('Alias to Merge').selectOption('Alice');
  await page.getByLabel('Name to Keep').selectOption('Bob');
  await check(page, 'quote-merge', 1280, 800, 4);
  await check(page, 'quote-merge', 320, 568, 1);
  await expect(page.getByRole('button', { name: 'Merge Names' })).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('group', { name: 'Edit selected quotes' })).toHaveCount(0);
});

test('mobile quote search clears the pending query, keeps Close visible and restores focus', async ({ page }) => {
  await signIn(page, 'admin');
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/quotes');
  await page.getByRole('searchbox').fill('Seed quote');
  const open = page.getByRole('button', { name: /Filters and Sort/ });
  await open.click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: 'All Quotees' }).click();
  await sheet.getByRole('menuitemcheckbox', { name: 'Alice' }).click();
  await page.keyboard.press('Escape');
  await sheet.getByLabel('Through Date').fill('2030-05-12');
  await expect(sheet.getByRole('button', { name: 'Close' })).toBeInViewport();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(open).toBeFocused();
  await expect(open).toHaveText('Filters (2)');
  await open.click();
  await expect(sheet.getByRole('button', { name: 'Quotees (1)' })).toHaveAttribute('data-active', 'true');
  await sheet.getByRole('button', { name: 'Clear All Filters' }).click();
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await page.goto('/quotes');
  await expect(page.getByRole('searchbox')).toHaveValue('');
  await page.goto('/quotes?page=9999');
  const permalink = page.getByRole('link', { name: 'Permalink' }).last();
  await expect(permalink).toBeInViewport();
  const path = await permalink.getAttribute('href');
  await page.goto(path);
  await expect(page.locator('.library-heading')).toContainText(/1\/\d+ Quotes/);
});

test('unavailable artwork has a loaded card fallback and leaves no empty detail column', async ({ page }) => {
  const cover = '**/TheNerdsStill.png';
  await page.route(cover, route => route.fulfill({ status: 404 }));
  await page.goto('/games?q=200&page=1');
  const card = page.locator('.games-grid a[href="/games/200"]');
  const fallback = card.locator('.card-art.blank img');
  await expect(fallback).toBeVisible();
  await expect.poll(() => fallback.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  await card.click();
  const hero = page.locator('.detail-hero');
  await expect(hero.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(hero.locator('img')).toHaveCount(0);
  expect(await hero.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length)).toBe(1);
  await page.unroute(cover);
  await page.reload();
  await expect(hero.locator('img')).toHaveCSS('object-fit', 'contain');
  await expect.poll(() => hero.locator('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
});

test('achievement list and jump link appear together, independent of deferred player progress', async ({ page }) => {
  await signIn(page, 'member');
  await page.setViewportSize({ width: 390, height: 650 });
  let state = 'empty';
  let schemas = 0;
  let progress = 0;
  await page.route('**/api/steam/games/*/achievements', route => {
    schemas++;
    if (state === 'error') return route.fulfill({ status: 503, json: { message: 'Steam unavailable' } });
    return route.fulfill({ json: state === 'empty' ? [] : [{ id: '1', name: 'A first step', hidden: false }] });
  });
  await page.route('**/api/steam/games/*/achievement-progress', route => {
    progress++;
    return route.fulfill({ json: [{ name: 'A player', steamId: '1', status: 'synced', unlocks: [] }] });
  });
  const link = page.getByRole('link', { name: 'Achievements', exact: true });
  const panel = page.locator('#achievements');
  for (state of ['empty', 'error', 'populated']) {
    const schema = page.waitForResponse(response => response.url().endsWith('/achievements'));
    await page.goto('/games/200');
    await schema;
    await page.waitForLoadState('networkidle');
    await expect(link).toHaveCount(Number(state === 'populated'));
    await expect(panel).toHaveCount(Number(state === 'populated'));
    expect(progress).toBe(0);
  }
  expect(schemas).toBe(3);
  await link.click();
  await expect(panel).toBeInViewport();
  await expect(panel.getByText('0/1 unlocked')).toBeVisible();
  expect(progress).toBe(1);
  await page.goto('/games/201#achievements');
  await expect(panel).toBeInViewport();
  await expect(panel.getByText('0/1 unlocked')).toBeVisible();
  expect(schemas).toBe(4);
  expect(progress).toBe(2);
  const native = (await (await page.request.get('/api/catalog?search=Local+fixture')).json()).items[0];
  await page.goto('/games/' + native.id);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(native.name);
  await expect(link).toHaveCount(0);
  await expect(panel).toHaveCount(0);
  expect(schemas).toBe(4);
  expect(progress).toBe(2);
});

test('wishlist comparisons and price alerts work on a phone', async ({ page }) => {
  await signIn(page, 'admin');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/wishlists');
  await page.getByRole('button', { name: 'Deals & Overlap' }).click();
  await page.getByLabel('Two or more people').check();
  const item = page.getByRole('article').filter({ hasText: 'Fixture Alpha' });
  await expect(item).toContainText('2 interested');
  await item.getByRole('button', { name: 'Set Target Price' }).click();
  await item.getByLabel('Target price (USD)').fill('20');
  await check(page, 'wishlist', 320, 640);
  await item.getByRole('button', { name: 'Save Target' }).click();
  await expect(page.getByText('Saved. Turn on delivery', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Price Alerts' }).click();
  await expect(page.getByText('No price alerts yet.')).toBeVisible();
  await page.getByLabel('Enable Price Alerts').check();
  await expect(page.getByLabel('Send Discord DMs')).not.toBeChecked();
  await page.getByRole('button', { name: 'Save Preferences' }).click();
  await expect(page.getByRole('article')).toContainText('Fixture Alpha');
  await page.getByLabel('Set quiet hours').check();
  await check(page, 'alerts', 320, 640);
  await check(page, 'alerts', 1280, 800);
  await page.getByRole('button', { name: 'Refresh Alerts' }).click();
  await answerConfirmation(page, 'No', /Discard your unsaved delivery preferences/);
  await expect(page.getByLabel('Set quiet hours')).toBeChecked();
  await page.getByRole('button', { name: 'Remove target for Fixture Alpha' }).click();
  await expect(page.getByText('Targets (0/50)')).toBeVisible();
});

test('bracket locks on a live board and shows updated standings and correction history', async ({ page }) => {
  const token = await signIn(page, 'admin');
  const headers = { 'X-CSRF-TOKEN': token };
  await page.goto('/brackets');
  await page.getByRole('button', { name: 'New Bracket' }).click();
  await expect(page.getByLabel('Pick Deadline')).toBeVisible();
  await check(page, 'bracket-create', 320, 640);
  const create = await page.request.post('/api/brackets', { headers, data: {
    size: 2, name: 'Weekend Cup', teams: ['Red', 'Blue'], rounds: ['Final'], pickDeadline: new Date(Date.now() + 4000).toISOString(),
  } });
  await expect(create).toBeOK();
  const { id } = await create.json();
  await page.goto('/brackets/' + id);
  await page.getByRole('button', { name: 'My Picks' }).click();
  const select = page.getByLabel('Pick for Match 1');
  await select.selectOption('Blue');
  await expect(page.getByText('Picks saved')).toBeVisible();
  await expect(page.getByText('Standings', { exact: true })).toBeVisible({ timeout: 8000 });
  await expect(select).toHaveCount(0);
  await page.getByRole('button', { name: 'Master Bracket' }).click();
  const winner = page.getByLabel('Winner for Match 1');
  await winner.selectOption('Blue');
  await expect(page.locator('tbody tr td:last-child')).toHaveText('1');
  await winner.selectOption('Red');
  await expect(page.locator('tbody tr td:last-child')).toHaveText('0');
  await page.getByText('Correction History (1)').click();
  await expect(page.getByText(/Blue → Red/)).toBeVisible();
  await check(page, 'bracket', 320, 640);
  await check(page, 'bracket', 768, 1024);
  await expect(await page.request.delete('/api/brackets/' + id, { headers })).toBeOK();
});

test('admin can publish a reported mod-only game with a host and verify it in Game Night', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const name = 'Weekend Arcade Edition';
  const created = await page.request.post('/api/Games/manual', { headers, multipart: {
    Name: name, Platform: 'Arcade', 'Owners[0].SteamId': '76561198000000001', 'Owners[1].SteamId': '76561198000000002',
  } });
  await expect(created).toBeOK();
  const { id } = await created.json();
  try {
    await page.goto('/game-night');
    await page.getByLabel('First fixture player').check();
    await page.getByLabel('Second fixture player').check();
    await expect(page.getByLabel('Party Play Status')).toHaveValue('both');
    await expect(page.getByText('Required Systems')).toHaveCount(0);
    await expect(page.getByLabel('Include Unverified Crossplay')).not.toBeChecked();
    await page.getByLabel('Party Play Status').selectOption('unverified');
    await page.getByRole('combobox', { name: 'Mods', exact: true }).selectOption('only');
    await expect(page.getByLabel('Party Play Status')).toBeDisabled();
    await expect(page.getByLabel('Party Play Status')).toHaveValue('confirmed');
    await page.getByRole('combobox', { name: 'Mods', exact: true }).selectOption('include');
    await expect(page.getByLabel('Party Play Status')).toHaveValue('unverified');
    await page.getByRole('button', { name: 'Find Games' }).click();
    await expect(page.getByRole('article').filter({ hasText: name })).toContainText('Check multiplayer and group size');
    await page.goto('/games/' + id);
    await page.getByText('Suggest a Mode or Report an Issue').click();
    await page.getByLabel('What Have You Tried?').fill('2 players using the host patch');
    await page.getByRole('button', { name: 'Send for Review' }).click();
    await expect(page.getByText('Sent to the admins for review.')).toBeVisible();
    await page.goto('/admin?section=games&tool=party');
    const row = page.getByRole('article').filter({ hasText: name });
    await expect(row).toContainText('2 players using the host patch');
    await row.getByRole('button', { name: 'Review Mode' }).click();
    await row.getByLabel('How Can People Play?').selectOption({ label: 'Mod Only' });
    await row.getByLabel('Mod Maximum').fill('2');
    await row.getByLabel('Mod Name').fill('Arcade bridge');
    await row.getByLabel('Tested Version').fill('1.5');
    await row.getByLabel('Setup Guide').fill('https://example.org/play');
    await row.getByLabel('Who Installs It?').selectOption({ label: 'Host Only' });
    await row.getByLabel('One Owner Can Host').check();
    for (const [width, height] of [[320, 640], [768, 1024], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      await row.getByLabel('How Can People Play?').scrollIntoViewIfNeeded();
      await check(page, 'party-review', width, height);
    }
    await row.getByRole('button', { name: 'Save Party Settings' }).click();
    await expect(page.getByText(/Party settings saved/)).toBeVisible();
    await row.getByRole('button', { name: 'Resolve Report' }).click();
    await expect(row).toHaveCount(0);
    await page.goto('/game-night');
    await page.getByLabel('First fixture player').check();
    await page.getByLabel('Second fixture player').check();
    await page.getByRole('combobox', { name: 'Mods', exact: true }).selectOption('only');
    await page.getByRole('button', { name: 'Find Games' }).click();
    const match = page.getByRole('article').filter({ hasText: name });
    await expect(match).toContainText('Arcade bridge 1.5');
    await expect(match).toContainText('Host installs');
    await expect(match).toContainText('Host First fixture player');
    await match.getByRole('button', { name: 'Add to Shortlist' }).click();
    await page.getByRole('button', { name: /^(Save|Replace) Group Shortlist$/ }).click();
    await expect(page.getByText('Group shortlist saved.')).toBeVisible();
    for (const [width, height] of [[1440, 900], [820, 1180], [320, 640]]) {
      await page.setViewportSize({ width, height });
      await page.locator('.shortlist').first().scrollIntoViewIfNeeded();
      await check(page, 'game-night', width, height);
    }
    await page.getByRole('combobox', { name: 'Mods', exact: true }).selectOption('off');
    await page.getByRole('button', { name: 'Find Games' }).click();
    await expect(page.locator('.results h2').first()).toContainText('Players');
    await expect(match).toHaveCount(0);
  } finally {
    await expect(await page.request.delete('/api/Games/by-id/' + id, { headers })).toBeOK();
  }
});

test('light theme, rotation and a 1280 desktop at 200 percent scale keep controls reachable', async ({ browser }) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, ignoreHTTPSErrors: true });
  await page.emulateMedia({ colorScheme: "dark" });
  await restrictNetwork(page.context());
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const response = await page.request.post('/api/brackets', { headers, data: {
    name: 'Portrait bracket', size: 4, rounds: ['Semis', 'Final'], teams: ['A', 'B', 'C', 'D'],
  } });
  await expect(response).toBeOK();
  const { id } = await response.json();
  try {
    await page.goto('/profile');
    await page.getByRole('button', { name: 'Use Light Theme' }).click();
    await page.goto('/brackets/' + id);
    const selector = page.getByRole('combobox', { name: 'View', exact: true });
    await expect(selector).toHaveValue('-1');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(selector).toHaveValue('0');
    await selector.selectOption('1');
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(selector).toHaveValue('1');
    await page.goto('/games?page=1');
    await expect(page.locator('.games-grid .game-card')).toHaveCount(48);
    await expect(page.locator('html')).toHaveClass(/light/);
    // A browser zoom of 200% halves the layout viewport and doubles its pixel density.
    await check(page, 'games-light-zoom', 640, 400, 2);
    const toggle = page.getByRole('button', { name: /Filters and Sort/ });
    await toggle.click();
    await page.getByRole('button', { name: 'All Owners' }).click();
    await page.getByRole('menuitemcheckbox', { name: 'First fixture player' }).click();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Owners (1)', exact: true })).toHaveAttribute('data-active', 'true');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(toggle).toBeFocused();
    await check(page, 'active-light-zoom', 640, 400, 2);
  } finally {
    await page.request.delete('/api/brackets/' + id, { headers });
    await page.close();
  }
});

test('admin can inspect a run and keep a missing Steam copy from a phone', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const steamId = '76561198000000001';
  const imported = await page.request.post('/api/Games/playnite', { headers, multipart: {
    steamId, file: { name: 'keep.csv', mimeType: 'text/csv',
      buffer: Buffer.from('Name,Sources,Game Id\nOverlook Test 919018,Steam,919018\n') },
  } });
  await expect(imported).toBeOK();
  try {
    const job = await page.request.post('/api/update-jobs', { headers, data: { kind: 'libraries', steamIds: [steamId] } });
    await expect(job).toBeOK();
    const { operationId } = await job.json();
    await expect.poll(async () => (await (await page.request.get('/api/update-jobs/' + operationId)).json()).phase,
      { timeout: 30000 }).toBe('Completed');
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto('/admin?section=maintenance&tool=runs');
    await page.getByRole('button', { name: 'Details', exact: true }).first().click();
    await expect(page.getByText(/updated · .* skipped · .* failed/)).toBeVisible();
    await expect(page.locator('pre')).toHaveCount(0);
    await check(page, 'runs', 320, 640);
    await page.getByText('Full Results').click();
    await expect(page.locator('pre').first()).toContainText('totalGamesCount');
    await page.goto('/admin?section=imports&tool=changes');
    const review = page.getByRole('article').filter({ hasText: 'First fixture player · Steam' });
    await review.getByRole('button', { name: /Missing/ }).click();
    const added = review.getByRole('listitem').filter({ hasText: 'Overlook Test 919018' });
    await expect(added).toBeVisible();
    await check(page, 'library-review', 320, 640);
    await added.getByRole('button', { name: 'Keep Copy' }).click();
    await expect(page.getByText(/Kept this copy/)).toBeVisible();
    await expect(added).toHaveCount(0);
    expect((await (await page.request.get('/api/Games/919018')).json()).ownedBy.steamId).toContain(steamId);
  } finally {
    await page.request.delete('/api/Games/919018', { headers });
  }
});

test('the quote library includes unassigned and Discord quotes by default', async ({ page }) => {
  await signIn(page, 'member');
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto('/quotes?guildId=legacy');
  await expect(page.getByText(/Legacy archive/).first()).toBeVisible();
  await expect(page.getByText(/Seed quote/).first()).toBeVisible();
  await check(page, 'combined-quotes', 320, 640);
  await page.getByRole('button', { name: /Filters and Sort/ }).click();
  await expect(page.getByLabel('Discord server')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'All Channels' })).toBeVisible();
});

test('an admin can preview, edit the second edition and undo a merge on a narrow screen', async ({ page, browser }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  await page.setViewportSize({ width: 390, height: 844 });
  const added = [];
  try {
    for (const title of ['Midnight Scramble', 'Midnight Scramble Deluxe']) {
      const response = await page.request.post('/api/Games/manual', { headers, multipart: {
        Name: title, Platform: 'Arcade', 'Owners[0].SteamId': '76561198000000001',
      } });
      await expect(response).toBeOK();
      added.push((await response.json()).id);
    }
    await page.goto('/admin?section=games&tool=manage');
    await page.getByRole('searchbox', { name: 'Game Name or App ID' }).fill('Midnight Scramble');
    await page.getByRole('button', { name: 'Search Catalog' }).click();
    await expect(page.getByRole('link', { name: 'Midnight Scramble', exact: true })).toBeVisible();
    await check(page, 'manage', 1440, 900);
    await check(page, 'manage', 390, 844);
    await page.getByRole('button', { name: /Edit Title for Midnight Scramble Deluxe/ }).click();
    const rename = page.getByRole('group', { name: 'Edit Title for Midnight Scramble Deluxe' });
    await expect(rename.getByLabel('Game Title')).toHaveValue('Midnight Scramble Deluxe');
    await check(page, 'rename', 320, 568);
    await rename.getByRole('button', { name: 'Cancel' }).click();
    await page.getByRole('button', { name: 'Delete Game Midnight Scramble Deluxe' }).click();
    await answerConfirmation(page, 'No', /Delete Midnight Scramble Deluxe from NerdHub for everyone/);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: /Keep Midnight Scramble \(/ }).click();
    await page.getByRole('button', { name: /Merge Midnight Scramble Deluxe/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Review Merge' });
    await expect(dialog).toContainText('Midnight Scramble Deluxe');
    await check(page, 'preview', 390, 844);
    await dialog.getByRole('button', { name: 'Confirm Merge' }).click();
    await expect(page.getByText('Merged Midnight Scramble Deluxe into Midnight Scramble.')).toBeVisible();
    await page.getByRole('button', { name: 'Party Settings' }).click();
    await page.getByLabel('Edition to Review').selectOption(added[1]);
    await page.getByLabel('How Can People Play?').selectOption('Mod Only');
    await page.getByLabel('Mod Name').fill('Shared Screen');
    await page.getByLabel('One Owner Can Host').check();
    await check(page, 'edition-admin', 390, 844);
    await page.getByRole('button', { name: 'Save Party Settings' }).click();
    await expect(page.getByText(/Party settings saved for Midnight Scramble Deluxe/)).toBeVisible();
    await page.goto('/games/' + added[0]);
    await expect(page.getByText('Shared Screen', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Edit Party Play' }).click();
    await page.getByLabel('Edition to Review').selectOption(added[1]);
    await expect(page.getByLabel('Mod Name')).toHaveValue('Shared Screen');
    await page.getByLabel('Tested Version').fill('2.0');
    await page.getByRole('button', { name: 'Save Party Settings' }).click();
    await expect(page.getByRole('region', { name: 'Party Play' })).toContainText('Shared Screen 2.0');
    const guest = await browser.newPage({ ignoreHTTPSErrors: true });
    try {
      await restrictNetwork(guest.context());
      await guest.goto('/games/' + added[0]);
      await expect(guest.getByText('Shared Screen', { exact: true })).toBeVisible();
      await expect(guest.getByText('Suggest a Mode or Report an Issue')).toHaveCount(0);
    } finally {
      await guest.close();
    }
    await page.goto('/admin?section=games&tool=history');
    const merge = page.locator('.history-row').filter({ hasText: 'Midnight Scramble Deluxe' });
    await expect(merge).toBeVisible();
    await check(page, 'history', 390, 844);
    await merge.getByRole('button', { name: 'Undo Merge' }).click();
    await answerConfirmation(page, 'Yes', /Restore “Midnight Scramble Deluxe” as a separate title/);
    await expect(merge).toContainText('Undone by');
    const read = async id => (await page.request.get('/api/Games/by-id/' + id)).json();
    expect((await read(added[0])).partyPlay ?? null).toBeNull();
    expect((await read(added[1])).partyPlay.mod).toMatchObject({ name: 'Shared Screen', version: '2.0' });
  } finally {
    for (const id of added) await page.request.delete('/api/Games/by-id/' + id, { headers });
  }
});

test('price alerts stay paused when the store region changes until the member confirms', async ({ page }) => {
  await signIn(page, 'member');
  await page.route('**/api/wishlist-deals/alerts', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    json.settings.country = 'ec';
    json.settings.enabled = true;
    await route.fulfill({ response, json });
  });
  await page.goto('/wishlists');
  await page.getByRole('button', { name: 'Price Alerts' }).click();
  await expect(page.getByRole('heading', { name: 'Store region changed' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save Preferences' })).toBeDisabled();
  await page.getByRole('button', { name: 'Use Current Region' }).click();
  await expect(page.getByRole('button', { name: 'Save Preferences' })).toBeEnabled();
  await expect(page.getByLabel('Enable Price Alerts')).not.toBeChecked();
  await expect(page.getByLabel('Send Discord DMs')).not.toBeChecked();
});

for (const [width, height] of [[375, 667], [390, 844]]) {
  for (const member of [false, true]) {
    test(`Party Play fits the scrolling sheet at ${width} with member=${member}`, async ({ browser }) => {
      const page = await browser.newPage({ viewport: { width, height }, hasTouch: true, ignoreHTTPSErrors: true });
      try {
        await restrictNetwork(page.context());
        if (member) await signIn(page, 'member');
        await page.goto('/games?page=1');
        await page.getByRole('button', { name: 'Filters and Sort' }).tap();
        const sheet = page.getByRole('dialog');
        const group = sheet.getByRole('group', { name: 'Party Play' });
        const tags = sheet.getByRole('button', { name: 'All Tags' });
        await expect(tags).toBeAttached();
        expect(await group.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
        const box = await group.boundingBox();
        expect((await tags.boundingBox()).y).toBeGreaterThanOrEqual(box.y + box.height);
        const number = group.getByLabel('Number of Players');
        await number.tap();
        await number.fill('3');
        await number.press('Tab');
        for (const name of ['Connection Type', 'Play Mode']) {
          const select = group.getByLabel(name);
          await select.focus();
          await select.press('ArrowDown');
          await expect(select).toBeInViewport();
        }
        for (const name of ['Single Copy', 'Crossplay']) {
          const check = group.getByLabel(name);
          await check.tap();
          await expect(check).toBeChecked();
          await expect(check).toBeInViewport();
        }
        await tags.tap();
        await expect(sheet.getByRole('menu')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(sheet.getByRole('button', { name: 'All Owners' })).toHaveCount(member ? 1 : 0);
        await sheet.getByRole('button', { name: 'Clear Filters' }).tap();
        await expect(number).toHaveValue('');
        await expect(sheet.getByRole('button', { name: 'Close' })).toBeInViewport();
      } finally { await page.close(); }
    });
  }
}
