import { expect, test } from '@playwright/test';
import { firstSteamId, secondSteamId, restrictNetwork, signIn } from './support.mjs';

test('shared deals count people while individual wishlists stay separate through link and unlink', async ({ page, context }) => {
  await restrictNetwork(context);
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const get = async path => {
    const response = await page.request.get(path);
    await expect(response).toBeOK();
    return response.json();
  };
  const save = async data => {
    const response = await page.request.post('/api/Games/add-or-update-user-mapping', { headers, data });
    await expect(response).toBeOK();
  };
  const link = async primarySteamId => {
    const response = await page.request.put(`/api/Games/accounts/${secondSteamId}/primary`, {
      headers, data: { primarySteamId },
    });
    await expect(response).toBeOK();
  };
  const accounts = await get('/api/Games/get-all-usernames');
  const primary = accounts.find(row => row.steamId === firstSteamId);
  const alternate = accounts.find(row => row.steamId === secondSteamId);
  const shared = '/api/wishlist-deals?shared=true';
  const individual = steamId => get('/api/steam/wishlists?steamId=' + steamId);
  const before = await get(shared);
  expect(before.items).toMatchObject([{ appId: 200, interested: [primary.nickname, alternate.nickname] }]);
  let linked = false;
  try {
    await save({ ...alternate, discordId: null, expected: alternate });
    await link(firstSteamId);
    linked = true;
    const deals = await get('/api/wishlist-deals');
    expect(deals.items.find(item => item.appId === 200)).toMatchObject({
      interested: [primary.nickname], syncedAt: before.items[0].syncedAt,
    });
    expect(await get(shared)).toMatchObject({ items: [], total: 0, stores: before.stores });
    expect((await individual(firstSteamId)).items.map(item => item.appId)).toEqual([200, 201, 99999]);
    expect((await individual(secondSteamId)).items.map(item => item.appId)).toEqual([200]);
    await link(null);
    linked = false;
    expect((await get(shared)).items[0].interested).toEqual(before.items[0].interested);
  } finally {
    if (linked) await link(null);
    await save(alternate);
  }
});
