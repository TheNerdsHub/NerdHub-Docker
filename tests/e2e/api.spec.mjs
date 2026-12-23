import { test, expect } from '@playwright/test';
import {
  app, appVersion, production, identity, botToken, firstSteamId, secondSteamId, firstDiscordId, secondDiscordId,
  client, coverPng, query, restrictNetwork, signIn, waitForApp,
} from './support.mjs';

const exercised = new Set();
const routeKey = (method, path) => `${method.toUpperCase()} ${path.toLowerCase()}`;
const methods = new Set(['get', 'put', 'patch', 'post', 'delete', 'head', 'options', 'trace']);
let actors;
let spec;
let contexts;

async function call(actor, method, template, expected, options = {}) {
  const { path = {}, params, body, multipart, csrf = true, headers = {}, redirects = 0 } = options;
  const target = template.replace(/\{(\w+)\}/g, (_, key) => {
    if (path[key] === undefined) throw new Error(`Missing value for ${key} in ${template}`);
    return encodeURIComponent(path[key]);
  });
  const { api, token } = actors[actor];
  const response = await api.fetch(query(target, params), {
    method,
    maxRedirects: redirects,
    data: body === undefined ? undefined : JSON.stringify(body),
    multipart,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(csrf && token && method !== 'GET' ? { 'X-CSRF-TOKEN': token } : {}),
      ...headers,
    },
  });
  const statuses = Array.isArray(expected) ? expected : [expected];
  expect(statuses, `${actor} ${method} ${target} returned ${response.status()}: ${(await response.text()).slice(0, 900)}`)
    .toContain(response.status());
  if (actor !== 'production') exercised.add(routeKey(method, template));
  return response;
}

const get = async (actor, template, options) => (await call(actor, 'GET', template, 200, options)).json();
const post = async (actor, template, body, status = 200) =>
  (await call(actor, 'POST', template, status, { body })).json();
const jobStatus = '/api/update-jobs/{operationId}';

async function finishJob(operationId) {
  let status;
  await expect.poll(async () => {
    status = await get('admin', jobStatus, { path: { operationId } });
    return status.progress;
  }, { timeout: 45_000, intervals: [200, 500, 1000], message: `Waiting for job ${operationId}` }).toBe(100);
  expect(status.result).toBeTruthy();
  return status;
}

test.describe('Every registered HTTP endpoint', () => {
  test.describe.configure({ mode: 'serial' });

  test.beforeAll(async ({ browser }) => {
    await Promise.all([waitForApp(), waitForApp(production)]);
    const [anon, bot, release] = await Promise.all([client(), client(app, botToken), client(production)]);
    contexts = await Promise.all(['member', 'admin'].map(async role => {
      const context = await browser.newContext({ ignoreHTTPSErrors: true });
      await restrictNetwork(context);
      const page = await context.newPage();
      const token = await signIn(page, role);
      await page.close();
      return { role, context, token };
    }));
    actors = {
      anon: { api: anon }, bot: { api: bot }, production: { api: release },
      ...Object.fromEntries(contexts.map(({ role, context, token }) => [role, { api: context.request, token }])),
    };
  });

  test.afterAll(async () => {
    if (actors) {
      await Promise.all(['anon', 'bot', 'production'].map(role => actors[role].api.dispose()));
    }
    await Promise.all((contexts ?? []).map(({ context }) => context.close()));
  });

  test('application metadata, Development docs, static assets, and OIDC policies', async () => {
    expect(await get('anon', '/api/info')).toMatchObject({ service: 'NerdHub API', version: appVersion });
    const version = await get('anon', '/api/Version');
    expect(version).toMatchObject({ appVersion, latestBackendGitTag: null });
    expect(await get('anon', '/api/Version/releases')).toEqual({
      app: { deployedVersion: appVersion, latestVersion: appVersion },
      discord: { deployedVersion: 'v2024.01.01.000000', latestVersion: 'v2024.02.01.000000' },
    });
    expect(await get('anon', '/api/Version/health')).toMatchObject({ status: 'Healthy' });
    expect(await get('anon', '/api/Version/ready')).toMatchObject({ status: 'Ready' });

    spec = await get('anon', '/openapi/v1.json');
    expect(spec.info.title).toBe('NerdHub API');
    expect(await (await call('anon', 'GET', '/scalar', 200, { redirects: 5 })).text()).toMatch(/scalar/i);
    await call('production', 'GET', '/openapi/v1.json', 404);
    await call('production', 'GET', '/scalar', 404);
    const standalone = await call('production', 'GET', '/', 302);
    expect(standalone.headers().location).toBe('/api/info');

    for (const route of ['/', '/about', '/games/200', '/quotes', '/profile', '/admin', '/no-such-page']) {
      const spa = await call('anon', 'GET', route, 200);
      expect(spa.headers()['cache-control']).toBe('no-cache');
      expect(await spa.text()).toContain('id="root"');
    }
    const html = await (await call('anon', 'GET', '/', 200)).text();
    const [asset] = html.match(/\/_app\/immutable\/[^"'\s]+\.js/) ?? [];
    expect(asset).toBeTruthy();
    const script = await call('anon', 'GET', asset, 200, { headers: { 'Accept-Encoding': 'gzip' } });
    expect(script.headers()['cache-control']).toContain('immutable');
    expect(script.headers()['content-encoding']).toBe('gzip');
    await call('anon', 'GET', '/config.js', 200);
    await call('anon', 'GET', '/missing-file.js', 404);
    await call('anon', 'GET', '/api/unknown', 404);

    expect(await get('anon', '/api/session')).toMatchObject({
      loginEnabled: true, csrfToken: null, user: null, communityLinks: { calendar: 'https://fixtures/calendar' },
    });
    const open = await get('production', '/api/session');
    expect(open).toMatchObject({ loginEnabled: false, user: null, csrfToken: expect.any(String) });
    actors.production.token = open.csrfToken;
    await get('production', '/api/Quotes/page');
    await get('production', '/api/Games/get-all-usernames');
    const body = { steamId: '76561198000000019', username: 'New fixture player' };
    await call('production', 'POST', '/api/Games/add-or-update-user-mapping', 400, { body, csrf: false });
    await post('production', '/api/Games/add-or-update-user-mapping', body);
    expect((await get('member', '/api/session')).user.isAdmin).toBe(false);
    expect((await get('admin', '/api/session')).user.isAdmin).toBe(true);
    const challenge = await call('anon', 'GET', '/api/session/login', 302);
    expect(challenge.headers().location).toMatch(/^https:\/\/fixtures\/authorize\?/);
    await call('production', 'GET', '/api/session/login', 404);
    await call('anon', 'POST', '/api/session/login', 404);
    await call('anon', 'POST', '/api/session/logout', 401);
    await call('member', 'POST', '/api/session/logout', 400, { csrf: false });
  });

  test('manual games appear with the default price filter and use ObjectId for details and covers', async () => {
    const route = '/api/Games/manual';
    const detail = '/api/Games/by-id/{id}';
    const cover = detail + '/cover';
    const multipart = {
      Name: 'Manual arcade fixture', Platform: 'Arcade',
      'Owners[0].SteamId': firstSteamId, 'Owners[0].PlaytimeMinutes': '90',
      'Owners[1].Name': 'Local player', 'Owners[1].PlaytimeMinutes': '45',
      Cover: coverPng,
    };
    await call('member', 'POST', route, 403, { multipart });
    await call('admin', 'POST', route, 400, { multipart, csrf: false });
    const game = await (await call('admin', 'POST', route, 201, { multipart })).json();
    const path = { id: game.id };
    const other = await (await call('admin', 'POST', route, 201, {
      multipart: { Name: 'Second manual fixture', Platform: 'Arcade' },
    })).json();
    try {
      expect(game).toMatchObject({ appid: null, platformName: 'Arcade', totalPlaytimeMinutes: 135 });
      expect(other.id).not.toBe(game.id);
      expect((await get('anon', '/api/catalog', {
        params: { search: 'Manual arcade fixture', hideNoPrice: true, multiOwner: true, owners: firstSteamId },
      })).items).toContainEqual(expect.objectContaining({ id: game.id, manualOwnerNames: ['Local player'] }));
      expect(await get('anon', detail, { path })).toMatchObject({
        id: game.id, manualOwners: [{ name: 'Local player', playtimeMinutes: 45 }],
      });
      const image = await call('anon', 'GET', cover, 200, { path });
      expect(image.headers()['content-type']).toBe('image/webp');
      expect((await image.body()).subarray(8, 12).toString()).toBe('WEBP');
      await call('anon', 'GET', cover, 404, { path: { id: other.id } });
    } finally {
      await call('admin', 'DELETE', detail, 204, { path });
      await call('admin', 'DELETE', detail, 204, { path: { id: other.id } });
    }
    await call('anon', 'GET', detail, 404, { path });
  });

  test('Playnite imports replace per-owner time and hold fuzzy matches for review', async () => {
    const route = '/api/Games/playnite';
    const detail = '/api/Games/by-id/{id}';
    const name = 'Playnite import fixture';
    const file = (rows) => ({
      name: 'library.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(`Name,Sources,Game Id,Platforms,Time Played\n${rows.join('\n')}\n`),
    });
    const row = seconds => `${name},GOG,nerdhub-e2e-1,Windows,${seconds}`;
    const multipart = { file: file([row(5400)]), steamId: firstSteamId };
    await call('member', 'POST', route, 403, { multipart });
    const imported = await call('admin', 'POST', route, 200, { multipart });
    const catalog = () => get('anon', '/api/catalog', { params: { search: 'Playnite import' } });
    const [game] = (await catalog()).items;
    expect(game).toBeDefined();
    const path = { id: game.id };
    try {
      expect(await imported.json()).toMatchObject({ imported: 1, skipped: 0, reviewCount: 0 });
      expect(game).toMatchObject({ appid: null, librarySource: 'GOG', platformName: 'Windows' });
      expect((await get('anon', detail, { path })).totalPlaytimeMinutes).toBe(90);
      await call('admin', 'POST', route, 200, { multipart });
      expect((await get('anon', detail, { path })).totalPlaytimeMinutes).toBe(90);
      await call('admin', 'POST', route, 200, { multipart: { file: file([row(3600)]), steamId: firstSteamId } });
      await call('admin', 'POST', route, 200, { multipart: { file: file([row(1800)]), steamId: secondSteamId } });
      expect((await catalog()).items.map(item => item.id)).toEqual([game.id]);
      expect(await get('anon', detail, { path })).toMatchObject({
        totalPlaytimeMinutes: 90,
        playtimeByUser: {
          [firstSteamId]: { playtime_forever: 60 },
          [secondSteamId]: { playtime_forever: 30 },
        },
      });

      const fuzzy = { file: file(['Playnite import fixtur,Epic,nerdhub-e2e-2,Windows,600']), steamId: firstSteamId };
      const review = await call('admin', 'POST', route, 200, { multipart: fuzzy });
      expect(await review.json()).toMatchObject({
        imported: 0, skipped: 1, reviewCount: 1,
        potentialDuplicates: [{ row: 1, matches: [{ id: game.id, name }] }],
      });
      expect((await catalog()).items).toHaveLength(1);
      const approved = await call('admin', 'POST', route, 200, { multipart: { ...fuzzy, keepSeparate: '1' } });
      expect(await approved.json()).toMatchObject({ imported: 1, reviewCount: 0 });
      const other = (await catalog()).items.find(item => item.id !== game.id);
      expect(other).toBeDefined();
      await call('admin', 'DELETE', detail, 204, { path: { id: other.id } });

      const title = detail + '/title';
      const body = { name: '$Cleaned Playnite title' };
      await call('member', 'POST', title, 403, { path, body });
      await call('admin', 'POST', title, 204, { path, body });
      const details = detail + '/details';
      const edit = { shortDescription: 'Edited Playnite description', notes: 'Private catalog fixture' };
      await call('member', 'POST', details, 403, { path, body: edit });
      await call('admin', 'POST', details, 204, { path, body: edit });
      await call('admin', 'POST', route, 200, { multipart });
      expect(await get('anon', detail, { path })).toMatchObject({
        name: body.name, librarySource: 'GOG', totalPlaytimeMinutes: 120, ...edit,
      });
    } finally {
      await call('admin', 'DELETE', detail, 204, { path });
    }
  });

  test('Steam playtime replaces Playnite fallback, and blacklisted rows stay skipped', async () => {
    const route = '/api/Games/playnite';
    const upload = seconds => call('admin', 'POST', route, 200, {
      multipart: {
        steamId: firstSteamId,
        file: {
          name: 'steam.csv',
          mimeType: 'text/csv',
          buffer: Buffer.from(`Name,Sources,Game Id,Time Played\nUnrefreshed Steam Game,Steam,206,${seconds}\nFixture Blocklisted,Steam,205,100000\n`),
        },
      },
    });
    const game = () => get('anon', '/api/Games/{appid}', { path: { appid: 206 } });
    expect(await (await upload(5400)).json()).toMatchObject({ imported: 1, skipped: 1 });
    const before = await game();
    try {
      expect(before.playtimeByUser[firstSteamId].playtime_forever).toBe(90);
      const job = await post('admin', '/api/update-jobs', {
        kind: 'libraries', steamIds: [firstSteamId], appIds: [206],
      }, 202);
      await finishJob(job.operationId);
      expect(await game()).toMatchObject({
        id: before.id, name: 'Fixture Imported',
        playtimeByUser: { [firstSteamId]: { playtime_forever: 125 } },
      });
      await upload(9000);
      expect((await game()).playtimeByUser[firstSteamId].playtime_forever).toBe(125);
    } finally {
      await call('admin', 'DELETE', '/api/Games/{appid}', 204, { path: { appid: 206 } });
    }
  });

  test('catalog search, paging, filters, detail and playtime', async () => {
    const page = await get('anon', '/api/catalog');
    expect(page).toMatchObject({ total: 57, hasMore: true });
    expect(page.items).toHaveLength(48);
    const next = await get('anon', '/api/catalog', { params: { page: 2, includeTotal: false } });
    expect(next).toMatchObject({ total: null, hasMore: false });
    expect(next.items).toHaveLength(9);
    expect(new Set([...page.items, ...next.items].map(item => item.id)).size).toBe(57);
    const filtered = await get('anon', '/api/catalog', {
      params: { genres: 'Action', categories: 'Multi-player', owners: [firstSteamId, secondSteamId], onlyOnSale: true },
    });
    expect(filtered.items.map(game => game.appid)).toEqual([200]);
    expect((await get('anon', '/api/catalog', { params: { search: 200 } })).items[0].name).toBe('Fixture Alpha');
    expect((await get('anon', '/api/catalog', { params: { search: '.*' } })).items).toEqual([]);
    const featured = await get('anon', '/api/catalog/featured');
    expect(featured).toHaveLength(4);
    expect(featured[0].appid).toBe(200);
    expect(await get('anon', '/api/catalog/filters')).toMatchObject({
      genres: ['Action', 'Adventure'], owners: [firstSteamId, secondSteamId], categories: ['Multi-player'],
    });
    const labels = await get('anon', '/api/catalog/owners');
    expect(labels).toContainEqual({ steamId: firstSteamId, username: 'FirstPlayer', nickname: 'First fixture player' });
    expect(labels.every(label => !('discordId' in label))).toBe(true);

    const list = await call('anon', 'GET', '/api/Games', 200, {
      params: { genre: 'ACTION', platform: 'linux', take: 1 },
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(list.headers()['x-total-count']).toBe('1');
    expect(list.headers()['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(list.headers()['access-control-expose-headers'].toLowerCase()).toContain('x-total-count');
    expect((await list.json()).map(game => game.appid)).toEqual([200]);
    const path = { appid: 200 };
    expect(await get('anon', '/api/Games/{appid}', { path })).toMatchObject({
      appid: 200, name: 'Fixture Alpha', priceOverview: { currency: 'USD', final: 1999 },
    });
    await call('anon', 'GET', '/api/Games/{appid}', 404, { path: { appid: 999 } });
    expect(await get('anon', '/api/Games/{appId}/playtime', { path: { appId: 200 } })).toMatchObject({
      total_playtime_minutes: 120, total_playtime_formatted: '2h',
    });
    await call('anon', 'GET', '/api/Games/{appId}/playtime', 404, { path: { appId: 999 } });
  });

  test('lookup, random selection, shared ownership, and mapping authorization', async () => {
    await call('anon', 'GET', '/api/game-lookup', 401, { params: { appId: 200 } });
    await call('bot', 'GET', '/api/game-lookup', 400);
    expect(await get('bot', '/api/game-lookup', { params: { name: 'fixture alpha' } })).toMatchObject({
      game: { appid: 200, name: 'Fixture Alpha' }, ownerLabels: { [firstSteamId]: 'First fixture player' },
    });
    expect((await get('bot', '/api/game-lookup', { params: { name: 'Fixture Al' } })).matches)
      .toEqual([{ name: 'Fixture Alpha', appid: 200 }, { name: 'Fixture Alpine', appid: 201 }]);
    await call('bot', 'GET', '/api/game-lookup', 404, { params: { appId: 999 } });
    expect((await get('bot', '/api/game-lookup/random', { params: { genre: 'action', platform: 'linux' } })).game.appid).toBe(200);
    await call('bot', 'GET', '/api/game-lookup/random', 404, { params: { genre: 'unrecognized' } });

    const unlinked = '100000000000000089';
    const roster = { participants: [firstDiscordId, firstDiscordId, secondDiscordId, unlinked], discordIds: true, limit: 1 };
    expect(await post('bot', '/api/game-lookup/shared', roster)).toMatchObject({
      partySize: 3, targetSize: 3, total: 0, unresolved: [unlinked],
    });
    const shared = await post('bot', '/api/game-lookup/shared', { ...roster, partySize: 2 });
    expect(shared).toMatchObject({ partySize: 3, targetSize: 2, total: 1, unresolved: [unlinked], games: [{ appid: 200 }] });
    expect(shared.users).toHaveLength(2);
    expect((await post('bot', '/api/game-lookup/shared', { participants: ['FirstPlayer', 'SecondPlayer'] })).total).toBe(1);
    await call('member', 'POST', '/api/game-lookup/shared', 403, { body: { participants: [] } });

    expect(await post('anon', '/api/Games/get-usernames', [firstSteamId, 'unknown', firstSteamId])).toMatchObject({
      [firstSteamId]: { username: 'FirstPlayer' }, unknown: { username: 'Unknown User' },
    });
    await call('anon', 'GET', '/api/Games/get-all-usernames', 401);
    await call('anon', 'GET', '/api/Games/get-all-usernames', 401, { headers: { Authorization: 'Bearer wrong' } });
    expect(await get('bot', '/api/Games/get-all-usernames')).toContainEqual(expect.objectContaining({
      steamId: firstSteamId, discordId: firstDiscordId,
    }));
    const mapping = { steamId: '76561198000000019', username: 'New fixture player', discordId: '100000000000000019' };
    const mappingRoute = '/api/Games/add-or-update-user-mapping';
    await call('member', 'POST', '/api/Games/add-or-update-user-mapping', 403, { body: mapping });
    await call('bot', 'POST', mappingRoute, 401, { body: mapping });
    await call('admin', 'POST', mappingRoute, 400, { body: { ...mapping, steamId: '123' } });
    await post('admin', '/api/Games/add-or-update-user-mapping', { ...mapping, nickname: 'Admin updated' });
    expect(await get('bot', '/api/Games/get-all-usernames')).toContainEqual(expect.objectContaining({
      steamId: mapping.steamId, discordId: mapping.discordId, nickname: 'Admin updated',
    }));

    const otherSteam = { ...mapping, steamId: '76561198000000087' };
    await call('admin', 'POST', mappingRoute, 409, { body: { ...otherSteam, discordId: firstDiscordId } });
    const originalLink = await post('bot', '/api/game-lookup/shared', {
      participants: [firstDiscordId, secondDiscordId], discordIds: true,
    });
    expect(originalLink).toMatchObject({ unresolved: [], games: [{ appid: 200 }] });

    const simultaneous = [otherSteam, { ...otherSteam, steamId: '76561198000000088' }];
    const discordId = '100000000000000087';
    const responses = await Promise.all(simultaneous.map(body =>
      call('admin', 'POST', mappingRoute, [200, 409], { body: { ...body, discordId } })));
    expect(responses.map(response => response.status()).sort()).toEqual([200, 409]);
    const rejectedLink = simultaneous[responses.findIndex(response => response.status() === 409)];
    await post('admin', mappingRoute, { ...rejectedLink, discordId: '' });
    await post('admin', mappingRoute, { ...rejectedLink, steamId: '76561198000000090', discordId: '' });
    expect((await get('bot', '/api/Games/get-all-usernames')).filter(row => row.discordId === discordId)).toHaveLength(1);
  });

  test('quote paging, daily selection, capture deduplication, deletion, and channel configuration', async () => {
    await call('anon', 'GET', '/api/Quotes/page', 401);
    expect(await get('member', '/api/Quotes')).toHaveLength(52);
    const page = await get('member', '/api/Quotes/page');
    expect(page).toMatchObject({ total: 52, hasMore: true });
    expect(page.items).toHaveLength(48);
    const last = await get('member', '/api/Quotes/page', { params: { page: 2, includeTotal: false } });
    expect(last).toMatchObject({ total: null, hasMore: false });
    expect(last.items).toHaveLength(4);
    const timeFiltered = await get('member', '/api/Quotes/page', { params: {
      search: 'Seed quote', persons: 'Alice', channels: 'lounge', sort: 'quotedPersons',
      from: '2024-04-03T12:00:00Z', before: '2024-04-03T12:02:00Z',
    } });
    expect(timeFiltered.items.map(item => item.quoteText)).toEqual(['Seed quote 00']);
    expect(await get('member', '/api/Quotes/filters')).toEqual({
      persons: ['Alice', 'Bob'], submitters: ['Fixture submitter'], channels: ['general', 'lounge'],
    });
    expect((await get('bot', '/api/Quotes/random')).quoteText).toMatch(/^Seed quote/);
    const daily = await get('bot', '/api/Quotes/daily');
    expect((await get('member', '/api/Quotes/daily')).id).toBe(daily.id);

    const quote = { quoteText: 'Only one copy of this fixture', quotedPersons: ['Fixture author'],
      submitter: 'Fixture submitter', channelName: 'new-channel', messageId: '300000000000000060',
      timestamp: '2024-03-01T12:00:00.000Z' };
    await call('bot', 'POST', '/api/Quotes', 400, { body: { ...quote, quoteText: ' ' } });
    await call('member', 'POST', '/api/Quotes', 403, { body: quote });
    const receipts = await Promise.all(Array.from({ length: 4 }, () => call('bot', 'POST', '/api/Quotes', [200, 201], { body: quote })));
    expect(receipts.filter(response => response.status() === 201)).toHaveLength(1);
    const quotes = await Promise.all(receipts.map(response => response.json()));
    expect(new Set(quotes.map(entry => entry.id)).size).toBe(1);
    expect(Date.parse(quotes[0].timestamp)).toBe(Date.parse(quote.timestamp));
    expect(quotes[0].ingestedAt).toBeTruthy();
    expect((await get('member', '/api/Quotes/filters')).channels).toContain('new-channel');
    const id = { id: quotes[0].id };
    await call('member', 'DELETE', '/api/Quotes/{id}', 403, { path: id });
    await call('admin', 'DELETE', '/api/Quotes/{id}', 400, { path: id, csrf: false });
    await call('admin', 'DELETE', '/api/Quotes/{id}', 400, { path: { id: 'not-an-object-id' } });
    const removed = await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: id });
    expect(await removed.body()).toHaveLength(0);
    await call('admin', 'DELETE', '/api/Quotes/{id}', 404, { path: id });

    const config = { guildId: '200000000000000001', categoryId: '200000000000000002',
      categoryName: '#fixture', channelType: 'single' };
    const scope = { guildId: config.guildId };
    await call('member', 'GET', '/api/QuoteCategories', 403);
    await call('bot', 'GET', '/api/QuoteCategories/guild/{guildId}', 404, { path: scope });
    await call('bot', 'POST', '/api/QuoteCategories', 400, { body: { ...config, channelType: 'invalid' } });
    const initial = await post('bot', '/api/QuoteCategories', config, 201);
    const updated = await post('bot', '/api/QuoteCategories', { ...config, categoryId: '200000000000000003', channelType: 'category' });
    expect(updated.id).toBe(initial.id);
    expect(await get('bot', '/api/QuoteCategories/guild/{guildId}', { path: scope })).toMatchObject({
      categoryId: '200000000000000003', channelType: 'category',
    });
    expect(await get('admin', '/api/QuoteCategories')).toHaveLength(1);
    await call('admin', 'DELETE', '/api/QuoteCategories/guild/{guildId}', 204, { path: scope });
    await call('bot', 'GET', '/api/QuoteCategories/guild/{guildId}', 404, { path: scope });
    await call('admin', 'DELETE', '/api/QuoteCategories/guild/{guildId}', 404, { path: scope });
  });

  test('legacy refresh, async job deduplication, and Steam pricing with a currency mismatch', async () => {
    await call('bot', 'POST', '/api/Games/start-game-info-update', 401);
    await call('member', 'POST', '/api/update-jobs', 403, { body: { kind: 'prices' } });
    await call('admin', 'POST', '/api/Games/start-price-update', 400, { params: { batchSize: 0 } });
    await call('admin', 'POST', '/api/update-jobs', 400, { body: { kind: 'metadata', appIds: [200, 201] } });
    await call('admin', 'POST', '/api/update-jobs', 400, { body: { kind: 'libraries', steamIds: ['abc'] } });
    await call('admin', 'GET', jobStatus, 404, { path: { operationId: 'missing' } });

    await call('admin', 'POST', '/api/Games/update-game-info/{appid}', 409, { path: { appid: 205 } });
    await call('admin', 'POST', '/api/Games/update-game-info/{appid}', 404, { path: { appid: 999 } });
    await call('admin', 'POST', '/api/Games/update-game-info/{appid}', 200, { path: { appid: 200 } });
    expect(await get('anon', '/api/Games/{appid}', { path: { appid: 200 } })).toMatchObject({
      priceOverview: { currency: 'USD', final: 1500 }, ownedBy: { steamId: [firstSteamId, secondSteamId] },
    });

    const sync = await call('admin', 'POST', '/api/Games/update-owned-games', 200, {
      body: firstSteamId, params: { appIdsToUpdate: 206 },
    });
    expect(await sync.json()).toMatchObject({ updatedGamesCount: 1, failedGamesCount: 0 });
    expect((await get('anon', '/api/Games/{appid}', { path: { appid: 206 } })).name).toBe('Fixture Imported');

    const legacySync = await call('admin', 'POST', '/api/Games/start-update', 200, {
      body: firstSteamId, params: { appIdsToUpdate: 200 },
    });
    const { operationId: syncId } = await legacySync.json();
    expect(await finishJob(syncId)).toMatchObject({ phase: 'Completed' });
    expect(await get('admin', '/api/Games/update-progress/{operationId}', { path: { operationId: syncId } }))
      .toMatchObject({ progress: 100, phase: 'Completed' });
    expect(await get('admin', '/api/Games/update-result/{operationId}', { path: { operationId: syncId } }))
      .toMatchObject({ totalGamesCount: 1 });
    await call('admin', 'GET', '/api/Games/update-result/{operationId}', 404, { path: { operationId: 'missing' } });

    const meta = await Promise.all(Array.from({ length: 3 }, () => call('admin', 'POST', '/api/update-jobs', 202,
      { body: { kind: 'metadata', appIds: [201] } })));
    const receipts = await Promise.all(meta.map(response => response.json()));
    expect(new Set(receipts.map(receipt => receipt.operationId)).size).toBe(1);
    const operationId = receipts[0].operationId;
    expect(meta[0].headers().location).toContain(`/api/update-jobs/${operationId}`);
    expect(await finishJob(operationId)).toMatchObject({ phase: 'Completed' });

    const { operationId: prices } = await post('admin', '/api/Games/start-price-update');
    const result = await finishJob(prices);
    await call('admin', 'POST', jobStatus + '/blacklist', 400, { path: { operationId: prices }, body: [206, 204] });
    expect(result).toMatchObject({ phase: 'Partial', result: {
      freeGamesCount: 1, unavailableGamesCount: 1, failedGamesCount: 2, failedAppIds: [204, 206],
      storeLookupFailures: [206], skippedDueToBlacklist: [205],
    } });
    await call('admin', 'POST', jobStatus + '/blacklist', 200, { path: { operationId: prices }, body: [206] });
    const nextPrices = await post('admin', '/api/Games/start-price-update');
    expect((await finishJob(nextPrices.operationId)).result).toMatchObject({
      failedAppIds: [204], skippedDueToBlacklist: [205, 206], storeLookupFailures: [],
    });
    await call('admin', 'DELETE', '/api/Games/blacklist/{appId}', 204, { path: { appId: 206 } });
    const byId = id => get('anon', '/api/Games/{appid}', { path: { appid: id } });
    expect(await byId(202)).toMatchObject({ priceOverview: null, priceObservation: { status: 'free' } });
    expect(await byId(203)).toMatchObject({ priceOverview: null, priceObservation: { status: 'unavailable' } });
    expect(await byId(204)).toMatchObject({
      priceOverview: { currency: 'USD', final: 799, finalFormatted: '$7.99' },
      priceObservation: { status: 'stale', country: 'us' },
    });
    const { operationId: metadata } = await post('admin', '/api/Games/start-game-info-update');
    expect(await finishJob(metadata)).toMatchObject({ phase: 'Partial' });

    const trace = await (await actors.anon.api.get(`${identity}/observations`)).json();
    expect(trace).toContainEqual({ kind: 'library', steamId: firstSteamId, ids: [206] });
    expect(trace).toContainEqual(expect.objectContaining({ kind: 'price', country: 'us' }));
    expect(trace.every(entry => entry.kind === 'library' || entry.country === 'us')).toBe(true);
  });

  test('library review and manual additions respect permissions and allow retries', async () => {
    const queue = () => post('admin', '/api/update-jobs', { kind: 'libraries', steamIds: ['76561198000000088'] }, 202);
    const { operationId } = await queue();
    const { result } = await finishJob(operationId);
    expect(result.failedToFetchGameDetails.sort()).toEqual([780001, 780002]);
    const route = jobStatus + '/blacklist';
    const options = { path: { operationId }, body: [780001, 780002, 780001] };
    await call('member', 'POST', route, 403, options);
    await call('admin', 'POST', route, 400, { ...options, csrf: false });
    await call('admin', 'POST', route, 400, { ...options, body: [780001, 200] });
    expect(await (await call('admin', 'POST', route, 200, options)).json()).toEqual({ added: 2, alreadyListed: 0 });
    expect(await (await call('admin', 'POST', route, 200, options)).json()).toEqual({ added: 0, alreadyListed: 2 });
    const next = await finishJob((await queue()).operationId);
    expect(next.result.skippedDueToBlacklist.sort()).toEqual([780001, 780002]);
    const list = '/api/Games/blacklist';
    const remove = list + '/{appId}';
    const path = { appId: 780001 };
    await call('member', 'GET', list, 403);
    await call('member', 'POST', list, 403, { body: 834450 });
    await call('admin', 'POST', list, 400, { body: 834450, csrf: false });
    for (const body of [0, -1, 2147483648, 1.25]) await call('admin', 'POST', list, 400, { body });
    expect(await post('admin', list, 834450)).toEqual({ added: 1, alreadyListed: 0 });
    expect(await post('admin', list, 834450)).toEqual({ added: 0, alreadyListed: 1 });
    expect(await get('admin', list)).toContain(834450);
    await call('admin', 'DELETE', remove, 204, { path: { appId: 834450 } });
    await call('member', 'DELETE', remove, 403, { path });
    await call('admin', 'DELETE', remove, 400, { path, csrf: false });
    expect(await get('admin', list)).toEqual(expect.arrayContaining([780001, 780002]));
    await call('admin', 'DELETE', remove, 204, { path });
    await call('admin', 'DELETE', remove, 204, { path });
    expect(await get('admin', list)).not.toContain(780001);
    const retry = await finishJob((await queue()).operationId);
    expect(retry.result.failedToFetchGameDetails).toEqual([780001]);
    expect(retry.result.skippedDueToBlacklist).toEqual([780002]);
  });

  test('catalog deletion requires an admin and CSRF protection', async () => {
    const route = '/api/Games/{appid}';
    const path = { appid: 2147483647 };
    await call('anon', 'DELETE', route, 401, { path });
    await call('member', 'DELETE', route, 403, { path });
    await call('admin', 'DELETE', route, 400, { path, csrf: false });
    await call('admin', 'DELETE', route, 404, { path });
  });

  test('scheduled tasks can be managed by admins', async () => {
    const route = '/api/scheduled-tasks';
    const task = {
      task: { kind: 'prices' }, frequency: 'hours', intervalHours: 12, timeZoneId: 'UTC',
      localRunAt: new Date(Date.now() + 86400000).toISOString().slice(0, 16),
    };
    await call('member', 'GET', route, 403);
    const created = await post('admin', route, task, 201);
    const path = { id: created.id };
    expect(await get('admin', route)).toContainEqual(expect.objectContaining({ id: created.id, enabled: true }));
    try {
      const edited = await call('admin', 'PUT', route + '/{id}', 200, {
        path, body: { ...task, intervalHours: 8 },
      });
      expect(await edited.json()).toMatchObject({ intervalHours: 8 });
      const disabled = await call('admin', 'POST', route + '/{id}/enabled', 200, { path, body: { enabled: false } });
      expect(await disabled.json()).toMatchObject({ enabled: false });
    } finally {
      await call('admin', 'DELETE', route + '/{id}', 204, { path });
    }
  });

  test('members can submit bracket picks and admins can record results', async () => {
    const route = '/api/brackets';
    const input = { name: 'Fixture tournament', size: 2, teams: ['First', 'Second'], rounds: ['Final'] };
    await call('member', 'POST', route, 403, { body: input });
    const bracket = await post('admin', route, input, 201);
    const path = { id: bracket.id };
    expect(await get('member', route)).toContainEqual(expect.objectContaining({ id: bracket.id }));
    expect(await get('member', route + '/{id}', { path })).toMatchObject({ revision: 0 });
    const picks = route + '/{id}/picks';
    expect(await get('member', picks, { path })).toMatchObject({ revision: 0 });
    const picked = await call('member', 'PUT', picks, 200, { path, body: { match: 1, revision: 0, winner: 'Second' } });
    expect(await picked.json()).toMatchObject({ revision: 1 });
    const winner = route + '/{id}/winner';
    await call('admin', 'PUT', winner, 200, { path, body: { match: 1, revision: 0, winner: 'First' } });
    expect(await get('member', route)).toContainEqual(expect.objectContaining({ id: bracket.id, champion: 'First' }));
  });

  test('Steam social reads and catalog management observe their API contracts', async () => {
    await call('anon', 'GET', '/api/steam/wishlists', 401);
    expect(await get('member', '/api/steam/wishlists')).toMatchObject({ accounts: expect.any(Array) });
    const path = { appId: 987654321 };
    await call('anon', 'GET', '/api/steam/games/{appId}/achievements', 404, { path });
    await call('member', 'GET', '/api/steam/games/{appId}/achievement-progress', 404, { path });
    const suggestions = '/api/Games/merge-suggestions';
    await call('member', 'GET', suggestions, 403);
    expect(await get('admin', suggestions)).toMatchObject({ items: expect.any(Array) });
    const invalidPair = { sourceId: 'bad-id', targetId: 'bad-id' };
    await call('admin', 'POST', suggestions + '/dismiss', 400, { body: invalidPair });
    await call('admin', 'POST', '/api/Games/merge', 400, { body: invalidPair });
    const game = (await get('anon', '/api/catalog', { params: { search: '200' } })).items[0];
    await call('admin', 'POST', '/api/Games/by-id/{id}/party-play', 400, {
      path: { id: game.id }, body: { partyPlay: { minPlayers: 9, maxPlayers: 4, singleCopy: false } },
    });
    const metadata = '/api/Games/metadata';
    await call('member', 'GET', metadata + '/unlinked', 403);
    expect(await get('admin', metadata + '/unlinked')).toMatchObject({ items: expect.any(Array), igdbEnabled: false });
    await call('admin', 'GET', metadata + '/igdb', 503, { params: { title: 'Fixture game' } });
    await call('admin', 'POST', metadata + '/by-id/{id}/igdb', 503, {
      path: { id: game.id }, body: { igdbId: 42 },
    });
    await call('member', 'GET', metadata + '/steam', 403, { params: { title: 'Fixture game' } });
    await call('admin', 'GET', metadata + '/steam', 400);
    const pending = metadata + '/pending-steam';
    const manualBlacklist = metadata + '/manual-blacklist';
    const metadataPath = { id: game.id };
    await call('member', 'GET', pending, 403);
    expect(await get('admin', pending)).toEqual(expect.any(Array));
    await call('admin', 'POST', pending, 400, { body: [] });
    expect(await get('admin', manualBlacklist)).toEqual(expect.any(Array));
    await call('admin', 'DELETE', manualBlacklist + '/{id}', 204, { path: metadataPath });
    await call('admin', 'POST', metadata + '/by-id/{id}/blacklist-and-delete', 409, { path: metadataPath });
    await call('admin', 'GET', metadata + '/by-id/{id}/steam', 404, { path: metadataPath });
    await call('admin', 'POST', metadata + '/by-id/{id}/ignore-steam-match', 404, { path: metadataPath });
    await call('admin', 'DELETE', metadata + '/by-id/{id}/ignore-steam-match', 404, { path: metadataPath });
    await call('admin', 'POST', metadata + '/by-id/{id}/steam', 409, { path: metadataPath, body: { appId: 201 } });
  });

  test('logout removes the authenticated session', async () => {
    await call('member', 'POST', '/api/session/logout', 200);
    expect(await get('member', '/api/session')).toMatchObject({ user: null, csrfToken: null });
    await call('member', 'GET', '/api/Quotes', 401);
  });

  test('all live OpenAPI operations have an HTTP assertion', () => {
    const operations = Object.entries(spec.paths).flatMap(([path, pathItem]) =>
      Object.keys(pathItem).filter(method => methods.has(method)).map(method => routeKey(method, path)));
    expect(operations.length).toBeGreaterThan(20);
    expect(operations.filter(key => !exercised.has(key))).toEqual([]);
    console.log(`Covered ${operations.length} OpenAPI operations.`);
  });
});
