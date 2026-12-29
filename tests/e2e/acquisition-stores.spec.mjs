import { expect, test } from '@playwright/test';
import { restrictNetwork } from './support.mjs';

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
    await expect(section).not.toContainText('$5.99');
    await expect(page.locator('.pricing')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await section.screenshot({ path: '/artifacts/storefronts-' + width + '.png', animations: 'disabled' });
  });
}
