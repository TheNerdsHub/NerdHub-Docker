import { expect, test } from '@playwright/test';
import { botToken, client, restrictNetwork, signIn } from './support.mjs';

test('Discord finds aliases and draws the matching edition from public platform evidence', async ({ page, context }) => {
  await restrictNetwork(context);
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const bot = await client(undefined, botToken);
  const api = '/api/Games';
  const created = [];
  const create = async (name, fields, owner = {}) => {
    const response = await page.request.post(api + '/manual', { headers, multipart: { Name: name, Platform: 'PC', ...owner } });
    await expect(response).toBeOK();
    const game = await response.json();
    created.push(game.id);
    await post('/by-id/' + game.id + '/details', { expectedRevision: game.editRevision, ...fields });
    return game;
  };
  const post = async (path, data, status = 204) => {
    const response = await page.request.post(api + path, { headers, data });
    expect(response.status(), path + ' ' + (await response.text()).slice(0, 400)).toBe(status);
    if (status === 200) return response.json();
  };
  const lookup = async (params, status = 200) => {
    const response = await bot.get('/api/game-lookup' + (params.name ? '' : '/random'), { params });
    expect(response.status(), JSON.stringify(params)).toBe(status);
    if (status === 200) {
      const body = await response.json();
      expect(JSON.stringify(body)).not.toMatch(/Private Beacon Player|manualOwners|ownerLinks|ownerPlatforms|playtimeByUser|lastPlayedDate/i);
      return body.game;
    }
  };

  try {
    const root = await create('Beacon Desktop', {
      searchAliases: ['Northern Beacon desktop'], genres: ['Beacon desktop genre'],
    }, { 'Owners[0].Name': 'Private Beacon Player', 'Owners[0].PlaytimeMinutes': '34' });
    const child = await create('Beacon Pocket', {
      searchAliases: ['Northern Beacon [pocket]+'], genres: ['Beacon portable genre'],
      storefronts: [
        { name: 'Google Play', url: 'https://play.google.com/store/apps/details?id=fixture.beacon' },
        { name: 'PlayStation', url: 'https://store.playstation.com/product/beacon' },
      ],
    });
    expect((await lookup({ name: 'Northern Beacon desktop' })).id).toBe(root.id);
    const pair = { sourceId: child.id, targetId: root.id };
    const preview = await post('/merge-preview', [pair], 200);
    await post('/merge', { ...pair, expectedRevision: preview.revision });
    try {
      const selected = {
        id: root.id, matchedEditionId: child.id, ownerCount: 1,
        availability: { platforms: expect.arrayContaining(['Android', 'PlayStation']) },
      };
      for (const name of ['northern BEACON [pocket]+', '[pocket]+', 'Beacon Poc'])
        expect(await lookup({ name })).toMatchObject(selected);
      const shared = await lookup({ name: 'Northern Beacon' });
      expect(shared.id).toBe(root.id);
      expect(shared).not.toHaveProperty('matchedEditionId');

      const genre = 'Beacon portable genre';
      for (const platform of ['Android', 'PS', 'PC'])
        expect(await lookup({ genre, platform })).toMatchObject(selected);
      // A family link cannot identify a console generation. An unrelated
      // edition's genre cannot qualify the mobile edition, either.
      await lookup({ genre, platform: 'PS5' }, 404);
      await lookup({ genre: 'Beacon desktop genre', platform: 'Android' }, 404);
    } finally {
      const history = await (await page.request.get(api + '/merge-history')).json();
      await post('/undo-merge', { expectedRevision: history.revision, revision: history.items[0].revision });
    }
  } finally {
    await bot.dispose();
    for (const id of created)
      expect((await page.request.delete(api + '/by-id/' + id, { headers })).status()).toBe(204);
  }
});
