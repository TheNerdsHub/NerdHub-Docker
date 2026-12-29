import { expect, test } from '@playwright/test';
import { restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));
const detail = async (page, name) => {
  const { items } = await (await page.request.get('/api/catalog', { params: { search: name } })).json();
  await page.goto('/games/' + items.find(row => row.name === name).id);
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
};

// A local, wide upload keeps the wiki examples independent of external artwork.
async function sunriseCover(page) {
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 920;
    canvas.height = 430;
    const ctx = canvas.getContext('2d');
    ctx.scale(2, 2);
    const sky = ctx.createLinearGradient(0, 0, 0, 215);
    ['#654aa9', '#fa8891', '#ffcf88', '#688fc2', '#19486d'].forEach((color, i) => sky.addColorStop(i / 4, color));
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 460, 215);
    ctx.fillStyle = '#fff3ba';
    ctx.arc(295, 85, 39, 0, 2 * Math.PI);
    ctx.fill();
    for (const [color, path] of [
      ['#b66489', 'M0 114V83L46 92 92 61 148 99 190 83 248 114ZM306 114L365 78 393 90 428 57 460 73V114Z'],
      ['#684987', 'M0 129V65L49 91 80 79 119 113 160 102 193 123H140V129ZM336 122L386 102 402 105 460 81V127Z'],
      ['#ffdaa0', 'M251 120H332L298 125H272ZM264 134H309L262 138H247ZM304 147H334L292 151H274Z'],
      ['#222951', 'M0 215V113L53 123 86 151 126 158 166 199 215 215ZM460 215H320L368 191 406 146 460 138Z'],
    ]) {
      ctx.fillStyle = color;
      ctx.fill(new Path2D(path));
    }
    return canvas.toDataURL().split(',')[1];
  });
  return { name: 'sunrise.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') };
}

test('a single Steam sale destination is visible, an unlinked title has none and cheaper offers match the headline', async ({ page }) => {
  const section = page.locator('#storefronts');
  const jump = page.getByRole('link', { name: 'Storefronts' });
  await page.goto('/games/202');
  await expect(page.locator('.detail-hero .availability')).toContainText('1 store');
  await expect(jump).toHaveCount(0);
  await expect(section.getByRole('link', { name: 'Steam' })).toHaveAttribute('href', 'https://store.steampowered.com/app/202');
  await expect(section).toContainText('Free');
  await detail(page, 'Local fixture 00');
  await expect(section).toHaveCount(0);
  await expect(page.locator('.detail-hero .availability')).toHaveCount(0);
  await expect(jump).toHaveCount(0);
  await page.goto('/games/201');
  await expect(page.locator('.pricing')).toContainText('$9.99');
  await expect(page.locator('.detail-hero .availability')).toContainText('2 stores');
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

test('one PC edition shows all five linked storefronts and their platforms without implying ownership', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const name = 'Sunrise Islands';
  const created = await page.request.post('/api/Games/manual', { headers, multipart: {
    Name: name, Platform: 'PC (Windows)', Description: 'Build a town with friends on a chain of islands.',
    Cover: await sunriseCover(page),
  } });
  await expect(created).toBeOK();
  const { id, editRevision } = await created.json();
  const path = '/api/Games/by-id/' + id;
  const rows = [
    ['Microsoft Store', 'PC', 'pc'], ['PlayStation', 'PlayStation', 'playstation'],
    ['Nintendo', 'Nintendo', 'nintendo'], ['Google Play', 'Android', 'android'], ['App Store', 'iOS', 'ios'],
  ];
  try {
    await expect(await page.request.post(path + '/details', { headers, data: {
      expectedRevision: editRevision,
      storefronts: rows.map(([name, , icon]) => ({ name, url: 'https://example.org/games/' + icon })),
    } })).toBeOK();
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.goto('/games?q=' + encodeURIComponent(name));
    const card = page.locator('.game-card').filter({ hasText: name });
    const strip = card.locator('.availability');
    await expect(strip.getByText('5 stores')).toBeVisible();
    await expect(card.locator('.card-owners')).toContainText('0 Owners');
    await expect(strip.locator('svg')).toHaveCount(5);
    for (const [store, platform, icon] of rows) {
      await expect(strip.getByTitle(platform, { exact: true }).locator('svg')).toHaveAttribute('data-icon', icon);
      await expect(strip.getByText('5 stores')).toHaveAttribute('title', new RegExp(store));
    }
    expect(await strip.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.setViewportSize({ width: 1366, height: 768 });
    await expect(card.locator('.card-art')).toHaveCSS('object-fit', 'cover');
    await card.screenshot({ path: '/artifacts/availability-card.png', animations: 'disabled' });
    const link = card.getByRole('link');
    await expect(link).toHaveAccessibleName(/Available on.*PlayStation.*5 stores/);
    await link.press('Enter');
    await page.emulateMedia({ colorScheme: 'light' });
    await page.setViewportSize({ width: 375, height: 750 });
    const hero = page.locator('.detail-hero');
    for (const [store, platform] of rows) {
      await expect(hero.getByText(platform, { exact: true })).toBeVisible();
      await expect(page.locator('#storefronts').getByRole('link', { name: store })).toBeVisible();
    }
    await expect(hero.getByRole('link', { name: 'Storefronts' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expect(hero.locator('img')).toHaveCSS('object-fit', 'cover');
    await hero.screenshot({ path: '/artifacts/availability-phone.png', animations: 'disabled' });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1232, height: 860 });
    const header = await hero.boundingBox();
    const panel = await page.locator('#storefronts').boundingBox();
    await page.screenshot({ path: '/artifacts/availability-detail.png', animations: 'disabled',
      clip: { x: 0, y: header.y - 12, width: 1232, height: panel.y + panel.height - header.y + 24 } });

    // Additional supported systems have no extra stores. Overflow remains readable
    // through the card's accessible name, the tooltip and the full detail view.
    const latest = await (await page.request.get(path)).json();
    await expect(await page.request.post(path + '/details', { headers, data: {
      expectedRevision: latest.editRevision, systems: ['windows', 'mac', 'linux'],
    } })).toBeOK();
    await page.goto('/games?q=' + encodeURIComponent(name));
    await expect(strip.getByText('5 stores')).toBeVisible();
    await expect(strip.getByTitle(/PlayStation.*Nintendo.*Android.*iOS/)).toHaveText(/\+4/);
    await expect(link).toHaveAccessibleName(/Available on.*Mac.*Linux.*PlayStation.*iOS.*5 stores/);
  } finally {
    expect((await page.request.delete(path, { headers })).status()).toBe(204);
  }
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
    const hero = page.locator('.detail-hero');
    await expect(hero.getByRole('link', { name: 'Storefronts' })).toHaveCount(0);
    await expect(hero.getByRole('navigation', { name: 'Game Links' })).toHaveCount(0);
    await expect(hero.getByText('PC', { exact: true })).toBeVisible();
    await expect(hero.getByText('Xbox', { exact: true })).toBeVisible();
    await expect(hero.getByText('4 stores', { exact: true })).toBeVisible();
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

test('excluding a legacy seller alias removes its link, headline and price-filter match until restored', async ({ page }) => {
  // This quote predates store IDs. Its provider source is "GOG.com" and its saved name is obsolete.
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const read = async (url, params) => {
    const response = await page.request.get(url, { params });
    await expect(response).toBeOK();
    return response.json();
  };
  const catalog = params => read('/api/catalog', { search: '205', ...params });
  const { id, editRevision } = await read('/api/Games/205');
  const edit = async data => {
    await expect(await page.request.post('/api/Games/by-id/' + id + '/details', { headers, data })).toBeOK();
  };
  expect((await catalog({ hideNoPrice: true })).items).toMatchObject([{ priceStore: 'GOG' }]);
  await edit({ expectedRevision: editRevision, storefronts: [], excludedStoreIds: ['gog'] });
  try {
    expect((await read('/api/Games/205')).availability.stores).toEqual(['Steam']);
    for (const sort of ['name', 'price']) {
      const { items } = await catalog({ sort });
      expect(items[0].availability.stores).toEqual(['Steam']);
      expect(items[0].priceStore).toBeUndefined();
      expect(items[0].priceObservation.status).toBe('unavailable');
      expect(await catalog({ sort, hideNoPrice: true })).toMatchObject({ items: [], total: 0 });
    }
    expect(await catalog({ availableFrom: 'GOG' })).toMatchObject({ items: [], total: 0 });
  } finally {
    await edit({ expectedRevision: editRevision + 1, restoreFields: ['storefronts'] });
  }
  expect((await catalog({ hideNoPrice: true })).items).toMatchObject([{ priceStore: 'GOG' }]);
});
