import { expect, test } from '@playwright/test';
import { app, production, query, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const alpha = page => page.locator('.games-grid a[href="/games/200"]');

test('catalog distinguishes supported systems, listed stores and actual copies', async ({ page }) => {
  const facets = await (await page.request.get('/api/catalog/filters')).json();
  expect(facets.availableOn).toEqual(expect.arrayContaining(['PC', 'Linux']));
  expect(facets.availableFrom).toEqual(expect.arrayContaining(['Steam', 'GOG']));
  expect(facets).not.toHaveProperty('ownedOn');
  const search = (options, base = app) => page.request.get(query(base + '/api/catalog', { search: '200', ...options }));
  expect((await search({ ownedOn: 'PC' })).status()).toBe(401);
  const available = await search({ availableOn: ['Nintendo', 'linux'], availableFrom: ['GOG', 'Xbox'] });
  expect((await available.json()).items).toMatchObject([{ appid: 200, availability: {
    platforms: expect.arrayContaining(['PC', 'Linux']), stores: expect.arrayContaining(['Steam', 'GOG']),
  } }]);
  expect((await (await search({ availableOn: 'Linux', availableFrom: 'Xbox' })).json()).items).toEqual([]);
  // Open mode grants access to owner filters. The Steam copy is a PC copy,
  // even though the game also supports Linux.
  expect((await (await search({ ownedOn: 'PC' }, production)).json()).items).toMatchObject([{ appid: 200 }]);
  expect((await (await search({ ownedOn: 'Linux' }, production)).json()).items).toEqual([]);
});

test('guest mobile filters keep public choices and discard private copy filters before making a catalog request', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const requests = [];
  page.on('request', req => {
    const url = new URL(req.url());
    if (url.pathname === '/api/catalog') requests.push(url.searchParams);
  });
  const publicFilters = '/games?q=Fixture+Alpha&availableOn=Linux&availableFrom=GOG';
  await page.goto(publicFilters + '&ownedOn=PC');
  await expect(page).toHaveURL(app + publicFilters);
  await expect(alpha(page)).toBeVisible();
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.every(p => !p.has('ownedOn'))).toBe(true);
  await page.getByRole('button', { name: /Filters and Sort/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByRole('button', { name: /^Owned on/ })).toHaveCount(0);
  await button(sheet, 'Available on (1)').click();
  await expect(sheet.getByRole('menuitemcheckbox', { name: 'Linux' })).toHaveAttribute('aria-checked', 'true');
  await expect(sheet.getByRole('menuitemcheckbox', { name: 'Linux' }).locator('svg')).toBeVisible();
  await sheet.getByRole('menuitemcheckbox', { name: 'PC', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(button(sheet, 'Available on (2)')).toBeFocused();
  await expect(page).toHaveURL(url => url.searchParams.getAll('availableOn').join(',') === 'Linux,PC');
  await button(sheet, 'Clear Filters').click();
  await expect(button(sheet, 'Available from')).toHaveAttribute('data-active', 'false');
  await button(sheet, 'Close').click();
  await expect(page.locator('.filter-list')).toHaveCount(0);
});

test('members can combine availability choices with the keyboard and return to them after opening a game', async ({ page }) => {
  await signIn(page, 'member');
  await page.goto('/games?q=Fixture+Alpha');
  for (const [name, value] of [['Available on', 'Linux'], ['Available from', 'GOG'], ['Owned on', 'PC']]) {
    await button(page, name).click();
    const search = page.getByRole('group', { name: 'Availability' }).getByRole('searchbox');
    await expect(search).toBeFocused();
    await search.fill(value);
    await search.press('ArrowDown');
    const option = page.getByRole('menuitemcheckbox', { name: value, exact: true });
    await expect(option).toBeFocused();
    await option.press('Enter');
    await expect(option).toHaveAttribute('aria-checked', 'true');
    await page.keyboard.press('Escape');
    await expect(button(page, name + ' (1)')).toBeFocused();
  }
  await expect(page).toHaveURL(url => url.searchParams.get('ownedOn') === 'PC' &&
    url.searchParams.get('availableOn') === 'Linux' && url.searchParams.get('availableFrom') === 'GOG');
  const selected = page.url();
  await alpha(page).click();
  await expect(page.getByRole('heading', { name: 'Fixture Alpha', level: 1 })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(selected);
  await expect(button(page, 'Owned on PC ×')).toBeVisible();
  await page.goto('/games');
  await expect(button(page, 'Owned on (1)')).toHaveAttribute('data-active', 'true');
  await button(page, 'Owned on PC ×').click();
  await expect(page).toHaveURL(url => !url.searchParams.has('ownedOn') &&
    url.searchParams.get('availableOn') === 'Linux' && url.searchParams.get('availableFrom') === 'GOG');
  await page.setViewportSize({ width: 412, height: 915 });
  await page.getByRole('button', { name: /Filters and Sort/ }).click();
  const filters = page.getByRole('dialog').getByRole('group', { name: 'Availability' });
  await button(filters, 'Available on (1)').click();
  await expect(filters.getByRole('menuitemcheckbox', { name: 'Linux' })).toHaveAttribute('aria-checked', 'true');
  await expect(filters.getByRole('button', { name: 'Owned on' })).toBeVisible();
  expect(await filters.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await filters.screenshot({ path: '/artifacts/availability-filters.png', animations: 'disabled' });
});
