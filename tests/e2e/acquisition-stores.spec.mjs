import { expect, test } from '@playwright/test';
import { restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));
const detail = async (page, name) => {
  const { items } = await (await page.request.get('/api/catalog', { params: { search: name } })).json();
  await page.goto('/games/' + items.find(row => row.name === name).id);
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
};

test('a single Steam sale destination is visible, an unlinked title has none and cheaper offers match the headline', async ({ page }) => {
  const section = page.locator('#storefronts');
  const jump = page.getByRole('link', { name: 'Storefronts' });
  await page.goto('/games/202');
  await expect(jump).toBeVisible();
  await expect(section.getByRole('link', { name: 'Steam' })).toHaveAttribute('href', 'https://store.steampowered.com/app/202');
  await expect(section).toContainText('Free');
  await detail(page, 'Local fixture 00');
  await expect(section).toHaveCount(0);
  await expect(jump).toHaveCount(0);
  await page.goto('/games/201');
  await expect(page.locator('.pricing')).toContainText('$9.99');
  await expect(section.locator('.listing').filter({ hasText: 'GOG' })).toContainText('$9.99');
  await expect(section.getByRole('link', { name: 'GOG' })).toHaveAttribute('href', 'https://www.gog.com/game/alpine');
});

test('correcting a product link updates the wishlist and lookup without changing the quote', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const { id, editRevision } = await (await page.request.get('/api/Games/201')).json();
  const edit = async data => {
    await expect(await page.request.post('/api/Games/by-id/' + id + '/details', { headers, data })).toBeOK();
  };
  const deal = async () => {
    const response = await page.request.get('/api/wishlist-deals?search=Alpine&sales=true');
    await expect(response).toBeOK();
    const { items } = await response.json();
    return items.find(item => item.appId === 201).offers.find(row => row.offer.store === 'GOG');
  };
  const original = await deal();
  expect(original.offer.url).toBe('https://www.gog.com/game/alpine');
  const url = 'https://www.gog.com/game/alpine_corrected';
  await edit({ expectedRevision: editRevision, storefronts: [{ name: 'GOG.com', url },
    { name: 'Steam', url: 'https://store.steampowered.com/app/202' }] });
  try {
    const offer = { ...original.offer, url };
    expect(await deal()).toEqual({ ...original, offer });
    const { game } = await (await page.request.get('/api/game-lookup?appId=201')).json();
    expect(game.bestOffer).toEqual(offer);
    expect(game.listings.find(row => row.store.name === 'GOG').store.url).toBe(url);
    await page.goto('/wishlists');
    await page.getByRole('button', { name: 'Deals & Overlap' }).click();
    const card = page.getByRole('article').filter({ hasText: 'Fixture Alpine' });
    await expect(card.getByRole('link', { name: 'GOG' })).toHaveAttribute('href', url);
    await expect(card.getByRole('link', { name: 'Steam' })).toHaveAttribute('href', 'https://store.steampowered.com/app/201');
  } finally {
    await edit({ expectedRevision: editRevision + 1, restoreFields: ['storefronts'] });
  }
  expect(await deal()).toEqual(original);
});

test('a free Steam observation from a different region cannot hide a US offer', async ({ page }) => {
  for (const sort of ['name', 'price']) {
    const response = await page.request.get('/api/catalog', { params: { search: '205', hideNoPrice: true, sort } });
    expect((await response.json()).items).toMatchObject([{ appid: 205, priceStore: 'GOG',
      priceObservation: { status: 'priced', country: 'us' }, priceOverview: { currency: 'USD', final: 1299 } }]);
  }
  await page.goto('/games/205');
  await expect(page.locator('.pricing')).toContainText('$12.99');
  const rows = page.locator('#storefronts .listing');
  await expect(rows.filter({ hasText: 'Steam' })).toContainText('Unavailable');
  await expect(rows.filter({ hasText: 'GOG' })).toContainText('$12.99');
  await expect(rows.filter({ hasText: 'Free' })).toHaveCount(0);
});

test('the legacy Minecraft product and Xbox website yield one PC listing and one editable destination', async ({ page }) => {
  const name = 'Local fixture 49';
  const product = 'https://www.microsoft.com/en-us/p/-1-/9PJ8266BHFWN';
  await page.goto('/games?q=' + encodeURIComponent(name));
  const card = page.locator('.game-card').filter({ hasText: name });
  await expect(card.getByText('PC', { exact: true })).toBeVisible();
  await expect(card).not.toContainText('Xbox');
  await card.getByRole('link').first().click();
  await expect(page.locator('.detail-hero').getByText('PC', { exact: true })).toBeVisible();
  const section = page.locator('#storefronts');
  await expect(section.locator('h3')).toHaveText(['First-Party PC']);
  await expect(section.getByRole('link')).toHaveAttribute('href', product);
  await expect(section.getByRole('link')).toHaveText('Microsoft Store');
  const path = '/api/Games/by-id/' + new URL(page.url()).pathname.split('/').at(-1);
  await signIn(page, 'admin');
  const response = await page.request.get(path + '/editor');
  await expect(response).toBeOK();
  const { edition } = await response.json();
  expect(edition).toMatchObject({ platformName: 'PC (Windows)', librarySource: 'Xbox',
    storefronts: [{ storeId: 'microsoft', productId: '9PJ8266BHFWN', url: product }] });
});

test('a PC edition retains explicit console and PC links through edits, historical offers and restore', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  await detail(page, 'Local fixture 50');
  const path = '/api/Games/by-id/' + new URL(page.url()).pathname.split('/').at(-1);
  const read = async () => (await page.request.get(path + '/editor')).json();
  const initial = await read();
  expect(initial.edition.storefronts.map(row => row.storeId)).toEqual(['microsoft', 'xbox']);
  const edit = async data => {
    const expectedRevision = (await read()).edition.editRevision;
    await expect(await page.request.post(path + '/details', { headers, data: { expectedRevision, ...data } })).toBeOK();
  };
  const links = initial.edition.storefronts.map(({ name, url }) => ({ name, url }));
  links.push({ name: 'Humble', url: 'https://www.humblebundle.com/store/corrected' },
    { name: 'GMG', url: 'https://www.greenmangaming.com/games/corrected' });
  await edit({ platformName: 'PC', storefronts: links });
  try {
    await page.reload();
    const panel = page.locator('#storefronts');
    const names = ['Microsoft Store', 'Xbox', 'Humble Bundle', 'Green Man Gaming'];
    for (const [index, name] of names.entries()) {
      await expect(panel.getByRole('link', { name, exact: true })).toHaveAttribute('href', links[index].url);
    }
    await expect(panel).toContainText('Last known');
    await expect(panel).toContainText('Expired');
    await expect(page.locator('.pricing')).toHaveCount(0);
    const saved = await read();
    expect(saved.edition.storefronts.map(row => row.name)).toEqual(names);
    expect(saved.defaults.storefronts.map(row => row.productId)).toContain('console');
    const lookup = await page.request.get('/api/game-lookup?name=Local%20fixture%2050');
    await expect(lookup).toBeOK();
    expect((await lookup.json()).game.listings.map(row => row.store.url)).toEqual(links.map(row => row.url));
  } finally {
    await edit({ restoreFields: ['platformName', 'storefronts'] });
  }
  expect((await read()).edition.storefronts).toEqual(initial.edition.storefronts);
});

for (const width of [375, 1280]) {
  test('grouped storefronts distinguish links and historical offers at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 760 });
    await detail(page, 'Local fixture 50');
    await page.getByRole('link', { name: 'Storefronts' }).click();
    await expect(page).toHaveURL(/#storefronts$/);
    const section = page.locator('#storefronts');
    await expect(section).toBeInViewport();
    await expect(section.locator('h3')).toHaveText(['First-Party PC', 'First-Party Console', 'Third-Party PC']);
    await expect(section.getByRole('link', { name: 'Xbox' })).toHaveCount(1);
    await expect(section.getByText('Link only')).toHaveCount(2);
    await expect(section).toContainText('$12.99 · Last known');
    await expect(section).toContainText('Observed');
    await expect(section).toContainText('Expired');
    const times = section.locator('.listing').filter({ hasText: 'Expired' }).locator('time');
    await expect(times).toHaveText([/^Observed /, /^Ended /]);
    expect(await times.evaluateAll(nodes => nodes.every(node => {
      const text = document.createRange();
      text.selectNodeContents(node);
      return text.getClientRects().length === 1;
    }))).toBe(true);
    await expect(section).not.toContainText('$5.99');
    await expect(page.locator('.pricing')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await section.screenshot({ path: '/artifacts/storefronts-' + width + '.png', animations: 'disabled' });
  });
}
