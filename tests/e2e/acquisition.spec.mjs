import { expect, test } from '@playwright/test';
import { restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

// The browser clock is deliberately different from the API's Date header.
function timedSale(expired) {
  return {
    headers: { date: expired ? 'Wed, 03 Apr 2024 12:01:00 GMT' : 'Wed, 03 Apr 2024 12:00:00 GMT' },
    offer: { store: 'GOG', country: 'us', current: !expired, status: expired ? 'expired' : 'priced',
      price: { currency: 'USD', final: 999, discountPercent: 60, finalFormatted: '$9.99' },
      observedAt: '2024-04-03T12:00:00Z', expiry: '2024-04-03T12:00:30Z' },
  };
}

test('an open game switches to the next offer at expiry without waiting for a catalog edit', async ({ page }) => {
  await page.clock.install();
  let reads = 0;
  await page.route('**/api/Games/201', async route => {
    const { headers, offer } = timedSale(++reads > 1);
    const steamOffer = { store: 'Steam', current: true, status: 'priced', country: 'us',
      price: { currency: 'USD', final: 1299, finalFormatted: '$12.99' } };
    await route.fulfill({ headers, json: { name: 'Fixture Alpine', appid: 201, ownerCount: 0, steamOffer,
      bestOffer: offer.current ? offer : steamOffer,
      listings: [steamOffer, offer].map(row => ({ store: { name: row.store, group: 'First-Party PC' }, offer: row })) } });
  });
  await page.goto('/games/201');
  await expect(page.locator('.pricing')).toContainText('$9.99');
  await page.clock.fastForward(31_000);
  await expect(page.locator('.pricing')).toContainText('$12.99');
  await expect(page.locator('#storefronts')).toContainText('Expired');
  expect(reads).toBe(2);
});

test('an open wishlist rechecks expiring prices without replacing a target draft', async ({ page }) => {
  await signIn(page, 'member');
  await page.clock.install();
  let reads = 0;
  await page.route('**/api/wishlist-deals?*', async route => {
    const { headers, offer } = timedSale(++reads > 1);
    await route.fulfill({ headers, json: { country: 'us', currency: 'USD', stores: ['GOG'], pageSize: 24, total: 1,
      items: [{ name: 'Fixture Alpine', appId: 201, interested: ['Player'], inCatalog: true,
        offers: [{ offer, compatible: false, fresh: false }] }] } });
  });
  await page.goto('/wishlists');
  await page.getByRole('button', { name: 'Deals & Overlap' }).click();
  const game = page.getByRole('article').filter({ hasText: 'Fixture Alpine' });
  await expect(game).toContainText('$9.99');
  await game.getByRole('button', { name: /Set Target Price|Edit Target/ }).click();
  const price = game.getByLabel('Target Price (USD)');
  await price.fill('8.50');
  await page.clock.fastForward(31_000);
  await expect(game).toContainText('Expired');
  await expect(price).toHaveValue('8.50');
  expect(reads).toBe(2);
});

test('an older catalog offer appears on sale in Wishlists without qualifying for alerts', async ({ page }) => {
  await signIn(page, 'member');
  const response = await page.request.get('/api/wishlist-deals?search=Alpine&sales=true');
  const { revision } = await (await page.request.get('/api/catalog/revision')).json();
  expect(response.headers()['x-catalog-revision']).toBe(revision);
  expect(response.headers()['cache-control']).toContain('no-store');
  const data = await response.json();
  expect(data.total).toBe(1);
  const current = data.items[0].offers.find(row => row.offer.store === 'GOG');
  const catalog = await (await page.request.get('/api/Games/201')).json();
  expect(current.offer).toEqual(catalog.bestOffer);
  for (const path of ['/api/catalog?search=Alpine&onlyOnSale=true', '/api/catalog?search=201&sort=price', '/api/catalog/featured']) {
    const body = await (await page.request.get(path)).json();
    const card = (body.items ?? body).find(row => row.appid === 201);
    expect(card).toMatchObject({ priceStore: current.offer.store, priceOverview: { final: current.offer.price.final } });
    expect(card).not.toHaveProperty('priceSource');
  }
  expect(current.fresh).toBe(false);
  await page.goto('/wishlists');
  await page.getByRole('button', { name: 'Deals & Overlap' }).click();
  await page.getByLabel('On Sale or Free').check();
  const card = page.getByRole('article').filter({ hasText: 'Fixture Alpine' });
  await expect(card).toContainText('$9.99');
  await expect(card).toContainText('Oldest list sync');
  await expect(card).toContainText('Observed');
  await expect(card).not.toContainText('Older price');
});

test('when the last sale on page two ends the previous page remains accessible with the same filters', async ({ page }) => {
  await signIn(page, 'member');
  await page.clock.install();
  let expired = false;
  const requests = [];
  await page.route('**/api/wishlist-deals?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    const number = Number(params.get('page'));
    const sales = params.get('sales') === 'true';
    requests.push([number, sales]);
    const { headers, offer } = timedSale(expired);
    if (number === 1) offer.expiry = null;
    const total = expired && sales ? 24 : 25;
    const items = Array.from({ length: number === 1 ? 24 : total - 24 }, (_, i) => ({
      appId: 100 * number + i, name: 'Game ' + number + '-' + i, interested: ['Player'],
      inCatalog: true, offers: [{ offer, compatible: false, fresh: false }],
    }));
    await route.fulfill({ headers, json: { country: 'us', currency: 'USD', stores: ['GOG'], pageSize: 24, total, items } });
  });
  await page.goto('/wishlists');
  await page.getByRole('button', { name: 'Deals & Overlap' }).click();
  const filter = page.getByLabel('On Sale or Free');
  await filter.check();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(page.getByText('Page 2 of 2')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Game 2-0' })).toBeVisible();
  expired = true;
  await page.clock.fastForward(31_000);
  await expect(page.getByRole('link', { name: 'Game 1-0' })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(24);
  await expect(filter).toBeChecked();
  await expect(page.getByText('No synced games match these filters.')).toHaveCount(0);
  expect(requests.slice(-3)).toEqual([[2, true], [2, true], [1, true]]);
});

test('a changed catalog revision refreshes an open deal without a wishlist sync or an alert reload', async ({ page }) => {
  await signIn(page, 'member');
  let revision = 'first';
  let dealReads = 0;
  let alertReads = 0;
  page.on('request', request => {
    if (request.url().endsWith('/api/wishlist-deals/alerts')) alertReads++;
  });
  await page.route('**/api/catalog/revision', route => route.fulfill({ json: { revision } }));
  await page.route('**/api/wishlist-deals?*', async route => {
    dealReads++;
    if (revision === 'offline') return route.fulfill({ status: 503 });
    const { offer } = timedSale(false);
    offer.expiry = null;
    if (revision === 'updated') offer.price = { ...offer.price, final: 500, finalFormatted: '$5.00' };
    await route.fulfill({ headers: { 'x-catalog-revision': revision }, json: {
      country: 'us', currency: 'USD', stores: ['GOG'], total: 1, pageSize: 24,
      items: [{ name: 'Fixture Alpine', appId: 201, interested: ['Player'], inCatalog: true,
        offers: [{ offer, compatible: false, fresh: false }] }],
    } });
  });
  await page.goto('/wishlists');
  await page.getByRole('button', { name: 'Deals & Overlap' }).click();
  const article = page.getByRole('article').filter({ hasText: 'Fixture Alpine' });
  await expect(article).toContainText('$9.99');
  await article.getByRole('button', { name: /Set Target Price|Edit Target/ }).click();
  const price = article.getByLabel('Target Price (USD)');
  await price.fill('4.75');
  revision = 'updated';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(article).toContainText('$5.00');
  await expect(price).toHaveValue('4.75');
  expect([dealReads, alertReads]).toEqual([2, 1]);
  revision = 'offline';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('alert')).toContainText('Could not refresh wishlists');
  await expect(article).toContainText('Price unconfirmed');
  await expect(article).not.toContainText('% off');
  await expect(price).toHaveValue('4.75');
  revision = 'restored';
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(article).toContainText('$9.99');
  await expect(price).toHaveValue('4.75');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect([dealReads, alertReads]).toEqual([4, 1]);
});

test('a target at capacity supports cancel, validation, conflicts and edits without resetting delivery', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'member') };
  const path = '/api/wishlist-deals/alerts';
  const settings = async () => (await (await page.request.get(path)).json()).settings;
  const original = await settings();
  const targets = [{ appId: 200, name: 'Fixture Alpha', amount: 1234 },
    ...Array.from({ length: 49 }, (_, i) => ({ appId: 10000 + i, name: '星'.repeat(190), amount: 999 }))];
  const put = async data => expect((await page.request.put(path, { headers, data })).status()).toBe(200);
  try {
    await put({ ...original, enabled: false, quietFrom: 120, quietUntil: 600, targets });
    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto('/wishlists');
    const alerts = page.getByRole('button', { name: 'Price Alerts' });
    await alerts.click();
    const edit = page.getByRole('button', { name: 'Edit Target for Fixture Alpha' });
    const price = page.getByLabel('Target Price (USD)');
    const save = page.getByRole('button', { name: 'Save Target' });
    await edit.click();
    await price.fill('-1');
    await save.click();
    expect(await price.evaluate(el => el.validity.valid)).toBe(false);
    await page.getByRole('button', { name: 'Cancel' }).click();
    await edit.click();
    await expect(price).toHaveValue('12.34');
    await page.route('**' + path, route => route.fulfill({ status: 503, json: 'Could not save the target.' }), { times: 1 });
    await price.fill('7.75');
    await save.click();
    await expect(page.getByRole('alert')).toContainText('Could not save');
    await expect(price).toHaveValue('7.75');
    expect((await settings()).targets[0].amount).toBe(1234);
    await put(await settings());
    await save.click();
    await expect(page.getByRole('alert')).toContainText('changed');
    await page.getByRole('button', { name: 'Reload Alerts' }).click();
    await edit.click();
    await price.fill('7.75');
    let release;
    const delayed = new Promise(resolve => { release = resolve; });
    await page.route('**' + path, async route => {
      await delayed;
      await route.continue();
    }, { times: 1 });
    const account = page.getByRole('button', { name: 'By Account' });
    try {
      await save.click();
      await expect(account).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Deals & Overlap' })).toBeDisabled();
      await expect(save).toBeDisabled();
    } finally { release(); }
    await expect(edit).toBeVisible();
    await expect(account).toBeEnabled();
    expect(await settings()).toMatchObject({ quietFrom: 120, quietUntil: 600, enabled: false,
      targets: [{ ...targets[0], amount: 775 }, ...targets.slice(1)] });
    await page.reload();
    await page.getByRole('button', { name: 'Deals & Overlap' }).click();
    await expect(page.getByRole('button', { name: /Edit Target.*7\.75/ })).toBeVisible();
    await alerts.click();
    await expect(page.locator('.target').filter({ hasText: 'Fixture Alpha' })).toContainText('$7.75');
  } finally {
    await put({ ...original, revision: (await settings()).revision });
  }
});

test('a delayed reload after a conflict never attaches a newer revision to an old Deals draft', async ({ page }) => {
  await signIn(page, 'member');
  const path = '/api/wishlist-deals/alerts';
  const saved = await (await page.request.get(path)).json();
  let reads = 0;
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  await page.route('**' + path, async route => {
    if (route.request().method() === 'PUT') {
      await route.fulfill({ status: 409, json: 'Your alerts changed.' });
      return;
    }
    const revision = ++reads;
    if (revision > 1) await delayed;
    await route.fulfill({ json: { ...saved, settings: { ...saved.settings, revision,
      targets: [{ appId: 200, name: 'Fixture Alpha', amount: revision === 1 ? 1234 : 500 }] } } });
  });
  await page.goto('/wishlists');
  await page.getByRole('button', { name: 'Deals & Overlap' }).click();
  const game = page.getByRole('article').filter({ hasText: 'Fixture Alpha' });
  const price = game.getByLabel('Target Price (USD)');
  await game.getByRole('button', { name: /Edit Target.*12\.34/ }).click();
  await price.fill('2.75');
  await game.getByRole('button', { name: 'Save Target' }).click();
  await expect(game.getByRole('alert')).toContainText('changed');
  try {
    await game.getByRole('button', { name: 'Reload Alerts' }).click();
    await expect.poll(() => reads).toBe(2);
    await expect(game).toBeVisible();
    await expect(price).toHaveCount(0);
    await expect(game.getByRole('button', { name: /Edit Target/ })).toHaveCount(0);
  } finally { release(); }
  await game.getByRole('button', { name: /Edit Target.*5\.00/ }).click();
  await expect(price).toHaveValue('5');
});
