import { expect, test } from '@playwright/test';
import { restrictNetwork, signIn } from './support.mjs';

test('Edit Game manages searchable aliases independently of titles and Steam IDs', async ({ browser, page }) => {
  await restrictNetwork(page.context());
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const read = async () => (await page.request.get('/api/Games/200')).json();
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
  const search = async search => (await (await page.request.get('/api/catalog', { params: { search } })).json()).items;
  try {
    await page.goto('/games/200');
    await edit.click();
    await aliases.fill(' L4D2  \n\nl4d2\nAlt spelling');
    await editor.getByRole('button', { name: 'Save Changes' }).click();
    await expect(editor).toHaveCount(0);
    expect((await page.request.post(endpoint, { headers, data })).status()).toBe(409);
    for (const query of ['l4d2', 'Alt spelling', 'Fixture Alpha', '200']) {
      expect(await search(query)).toMatchObject([{ id: original.id, name: 'Fixture Alpha' }]);
    }
    await page.reload();
    await edit.click();
    await expect(aliases).toHaveValue('L4D2\nAlt spelling');
    await aliases.fill('discard');
    await editor.getByRole('button', { name: 'Cancel' }).click();
    await edit.click();
    await expect(aliases).toHaveValue('L4D2\nAlt spelling');
    await aliases.clear();
    await editor.getByRole('button', { name: 'Save Changes' }).click();
    await expect(editor).toHaveCount(0);
    expect(await search('l4d2')).toEqual([]);
  } finally {
    const saved = await read();
    if (saved.searchAliases?.length) await page.request.post(endpoint, { headers,
      data: { expectedRevision: saved.editRevision, searchAliases: original.searchAliases ?? [] } });
  }
});
