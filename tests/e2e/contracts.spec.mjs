import { writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { botToken, client, firstSteamId, secondSteamId, restrictNetwork, signIn } from './support.mjs';

test('OpenAPI describes browser and Discord responses and the same title resolves in both', async ({ page }) => {
  const api = await client(undefined, botToken);
  const get = async url => {
    const response = await api.get(url);
    expect(response.status()).toBe(200);
    return response.json();
  };
  try {
    const { components: { schemas } } = await get('/openapi/v1.json');
    for (const shape of ['GameDetailResponse', 'CatalogCard', 'GameOffer', 'PartyCandidate', 'SharedGameResponse', 'QuoteLibrary']) {
      expect(schemas[shape], shape).toBeDefined();
    }
    const detail = await get('/api/Games/200');
    const manual = (await get('/api/catalog?search=Local+fixture+00')).items[0];
    const offline = await get('/api/Games/by-id/' + manual.id);
    const card = (await get('/api/catalog?search=200')).items[0];
    const lookup = await get('/api/game-lookup?appId=200');
    const shared = await (await api.post('/api/game-lookup/shared', {
      data: { participants: [firstSteamId, secondSteamId] },
    })).json();
    expect(offline.appid).toBeNull();
    expect(offline.priceOverview).toBeNull();
    expect(detail.id).toMatch(/^[\da-f]{24}$/);
    expect(card.id).toBe(detail.id);
    expect(lookup.game.id).toBe(detail.id);
    expect(lookup.game.bestOffer).toEqual(detail.bestOffer);
    expect(shared.games.some(item => item.id === detail.id)).toBe(true);
    expect(detail).not.toHaveProperty('manualCover');
    expect(detail).not.toHaveProperty('manualFields');
    await restrictNetwork(page.context());
    await signIn(page, 'member');
    const library = await page.request.get('/api/Quotes/library?guildId=legacy');
    await expect(library).toBeOK();
    const quotes = await library.json();
    expect(quotes.items).toHaveLength(1);
    expect(quotes.items[0].guildId).toBeNull();
    await writeFile('/artifacts/contracts.json', JSON.stringify({ detail, card, offline, manual, lookup, shared, quotes }));
  } finally { await api.dispose(); }
});
