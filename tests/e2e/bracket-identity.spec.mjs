import { expect, test } from '@playwright/test';
import { client, production, restrictNetwork, signIn } from './support.mjs';

const pending = '/brackets/100000000000000000000001';
const migrated = '/brackets/100000000000000000000002';

test('earlier picks stay private until verified and both boards show the same standings', async ({ page }) => {
  await restrictNetwork(page.context());
  const token = await signIn(page, 'member');
  await page.goto(pending);
  const picks = page.getByRole('button', { name: 'My Picks' });
  await expect(picks).toBeDisabled();
  await expect(page.getByText(/Earlier picks are saved/)).toBeVisible();
  await expect(page.getByText('Champion · North', { exact: true })).toBeVisible();
  const rows = page.locator('tbody tr');
  await expect(rows.locator('td')).toHaveText(['1', 'Earlier player', '1', '1', '2', 'Browser player', '1', '0']);
  const path = '/api' + pending + '/picks';
  expect(await (await page.request.get(path)).json()).toEqual({ migrationPending: true, revision: 0, matches: [] });
  const write = await page.request.put(path, { headers: { 'X-CSRF-TOKEN': token },
    data: { match: 1, revision: 0, winner: 'South' } });
  expect(write.status()).toBe(409);
  expect(await write.text()).toContain('Picks are paused');

  await page.goto(migrated);
  await expect(rows.locator('td')).toHaveText(['1', 'Earlier player (you)', '1', '1', '2', 'Browser player', '1', '0']);
  await picks.click();
  await expect(page.getByText('My Champion · North', { exact: true })).toBeVisible();
  await expect(page.getByText(/Earlier picks are saved/)).toHaveCount(0);
});

test('open mode still recognizes the original browser before and after verification', async () => {
  const browser = await client(production);
  const headers = { Cookie: 'NerdHub.Picks=1234567890abcdef1234567890abcdef' };
  try {
    for (const board of [pending, migrated]) {
      const response = await browser.get('/api' + board + '/picks', { headers });
      expect(response.status()).toBe(200);
      expect(await response.json()).toMatchObject({ revision: 2, matches: [{ winner: 'South' }] });
    }
  } finally {
    await browser.dispose();
  }
});
