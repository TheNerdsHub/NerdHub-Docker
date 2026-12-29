import { expect, test } from '@playwright/test';
import { firstSteamId, restrictNetwork, signIn } from './support.mjs';

test('stale nickname edits and duplicate adds cannot overwrite a newer Discord mapping', async ({ page, context }) => {
  await restrictNetwork(context);
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const read = async () => {
    const response = await page.request.get('/api/Games/get-all-usernames');
    await expect(response).toBeOK();
    return (await response.json()).find(row => row.steamId === firstSteamId);
  };
  const original = await read();
  const stale = await context.newPage();
  const admin = '/admin?section=accounts';
  const edit = async (tab, discordId) => {
    await tab.goto(admin);
    await tab.getByRole('button', { name: 'Edit ' + original.nickname, exact: true }).click();
    await expect(tab.getByLabel('Discord ID (Optional)', { exact: true })).toHaveValue(discordId ?? '');
  };
  const save = tab => tab.getByRole('button', { name: 'Save Account', exact: true }).click();
  try {
    let currentId = original.discordId;
    for (const next of ['1000000000000000999', null, original.discordId]) {
      await Promise.all([edit(page, currentId), edit(stale, currentId)]);
      await stale.getByLabel('Nickname (Optional)', { exact: true }).fill('Obsolete nickname');
      await page.getByLabel('Discord ID (Optional)', { exact: true }).fill(next ?? '');
      await save(page);
      await expect(page.getByText('Account saved.', { exact: true })).toBeVisible();
      await save(stale);
      await expect(stale.getByRole('alert')).toContainText('account changed');
      await expect(stale.getByLabel('Nickname (Optional)', { exact: true })).toHaveValue('Obsolete nickname');
      expect(await read()).toMatchObject({ steamId: firstSteamId, discordId: next,
        username: original.username, nickname: original.nickname, primarySteamId: original.primarySteamId });
      await stale.getByRole('button', { name: 'Discard Changes and Reload Accounts' }).click();
      await expect(stale.getByRole('heading', { name: 'Add Linked Account' })).toBeVisible();
      currentId = next;
    }
    await stale.getByLabel('Steam ID', { exact: true }).fill(firstSteamId);
    await stale.getByLabel('Username', { exact: true }).fill('Duplicate mapping');
    await save(stale);
    await expect(stale.getByRole('alert')).toContainText('already belongs');
    expect(await read()).toEqual(original);
  } finally {
    await stale.close();
    const restored = await page.request.post('/api/Games/add-or-update-user-mapping', { headers, data: original });
    await expect(restored).toBeOK();
  }
});
