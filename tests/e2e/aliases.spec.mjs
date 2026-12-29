import { expect, test } from '@playwright/test';
import { restrictNetwork, signIn } from './support.mjs';

test('Edit Game manages searchable aliases independently of titles and Steam IDs', async ({ browser, page }) => {
  await restrictNetwork(page.context());
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const created = await page.request.post('/api/Games/manual', { headers, multipart: { AppId: '550' } });
  await expect(created).toBeOK();
  const read = async () => (await page.request.get('/api/Games/550')).json();
  const original = await read();
  const endpoint = '/api/Games/by-id/' + original.id + '/details';
  const data = { expectedRevision: original.editRevision, searchAliases: ['L4D2'] };
  const other = await browser.newPage({ ignoreHTTPSErrors: true });
  await restrictNetwork(other.context());
  const member = await signIn(other, 'member');
  expect((await other.request.post(endpoint, { data, headers: { 'X-CSRF-TOKEN': member } })).status()).toBe(403);
  await other.close();
  const editor = page.getByRole('region', { name: 'Edit Game Details' });
  const aliases = editor.getByLabel('Search Aliases');
  const edit = page.getByRole('button', { name: 'Edit Game', exact: true });
  const results = async (search, options = {}) =>
    (await page.request.get('/api/catalog', { params: { search, ...options } })).json();
  const search = async search => (await results(search)).items;
  try {
    await page.goto('/games/550');
    await edit.click();
    await aliases.fill(' L4D2  \n\nl4d2\nAlt spelling');
    await editor.getByRole('button', { name: 'Save Changes' }).click();
    await expect(editor).toHaveCount(0);
    expect((await page.request.post(endpoint, { headers, data })).status()).toBe(409);
    await expect(await page.request.post('/api/Games/update-game-info/550', { headers })).toBeOK();
    for (const query of ['l4d2', 'Alt spelling', 'Left 4 Dead 2', '550']) {
      expect(await search(query)).toMatchObject([{ id: original.id, name: 'Left 4 Dead 2' }]);
    }
    expect((await results('L4D2', { genres: 'Adventure' })).total).toBe(0);
    expect((await results('L4D2', { genres: 'Action' })).total).toBe(1);
    await page.goto('/admin?section=games&tool=manage');
    await page.getByLabel('Game Name or App ID').fill('l4d2');
    await page.getByRole('button', { name: 'Search Catalog' }).click();
    await expect(page.getByRole('link', { name: 'Left 4 Dead 2', exact: true })).toBeVisible();
    for (const width of [375, 1280]) {
      const visitor = await browser.newPage({ ignoreHTTPSErrors: true, viewport: { width, height: 760 } });
      try {
        await restrictNetwork(visitor.context());
        const root = new URL(page.url()).origin;
        await visitor.route('**/api/steam/games/550/achievements', route =>
          route.fulfill({ json: [{ id: '1', name: 'Escape', hidden: false }] }));
        await visitor.goto(root + '/games?q=l4d2');
        const card = visitor.locator('.game-card a[href="/games/550"]');
        await expect(card).toContainText('Left 4 Dead 2');
        await card.click();
        await visitor.getByRole('link', { name: 'Achievements', exact: true }).click();
        await expect(visitor).toHaveURL(root + '/games/550#achievements');
        await visitor.getByRole('link', { name: 'Back to Catalog' }).click();
        await expect(visitor).toHaveURL(root + '/games?q=l4d2');
        await expect(card).toBeFocused();
        await visitor.goto(root + '/games/550#achievements');
        await expect(visitor.getByRole('link', { name: 'Back to Catalog' })).toHaveAttribute('href', '/games');
      } finally { await visitor.close(); }
    }
    await page.goto('/games/550');
    await page.reload();
    await edit.click();
    await expect(aliases).toHaveValue('L4D2\nAlt spelling');
    await aliases.fill('discard');
    await editor.getByRole('button', { name: 'Cancel' }).click();
    await edit.click();
    await expect(aliases).toHaveValue('L4D2\nAlt spelling');
    await aliases.fill('L4D2\nLocal fixture');
    await editor.getByRole('button', { name: 'Save Changes' }).click();
    await expect(editor).toHaveCount(0);
    const combined = await results('Local fixture', { page: 2, sort: 'name', descending: false });
    expect(combined.total).toBe(52);
    expect(combined.items).toHaveLength(4);
    await edit.click();
    await aliases.clear();
    await editor.getByRole('button', { name: 'Save Changes' }).click();
    await expect(editor).toHaveCount(0);
    expect(await search('l4d2')).toEqual([]);
  } finally {
    expect((await page.request.delete('/api/Games/550', { headers })).status()).toBe(204);
  }
});
