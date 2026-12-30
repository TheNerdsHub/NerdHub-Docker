import { test, expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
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
    contexts = await Promise.all(['member', 'guest', 'admin'].map(async role => {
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
    const common = {
      games: '/api/catalog', quotes: '/api/Quotes/page',
      health: '/api/Version/health', readiness: '/api/Version/ready',
    };
    const development = await get('anon', '/api/info');
    expect(development).toMatchObject({ service: 'NerdHub API', version: appVersion });
    expect(development.endpoints).toEqual({ ...common, openapi: '/openapi/v1.json', reference: '/scalar' });
    expect((await get('production', '/api/info')).endpoints).toEqual(common);
    for (const actor of ['anon', 'production']) {
      const health = await call(actor, 'GET', common.health, 200);
      expect(health.headers()['content-type']).toMatch(/^application\/json\b/);
      expect(await health.json()).toMatchObject({ status: 'Healthy' });
      expect(await get(actor, common.readiness)).toMatchObject({ status: 'Ready' });
      await get(actor, common.games);
      await get(actor === 'anon' ? 'member' : actor, common.quotes);
    }
    const otherOrigin = await call('anon', 'GET', common.health, 200, { headers: { Origin: 'http://localhost:3000' } });
    expect(otherOrigin.headers()['access-control-allow-origin']).toBeUndefined();
    const version = await get('anon', '/api/Version');
    expect(version).toMatchObject({ appVersion, latestBackendGitTag: null });
    expect(await get('anon', '/api/Version/releases')).toEqual({
      app: { deployedVersion: appVersion, latestVersion: appVersion },
      discord: { deployedVersion: 'v2024.01.01.000000', latestVersion: 'v2024.02.01.000000' },
    });
    spec = await get('anon', development.endpoints.openapi);
    await writeFile('/artifacts/openapi.json', JSON.stringify(spec, null, 2));
    expect(spec.info.title).toBe('NerdHub API');
    expect(await (await call('anon', 'GET', development.endpoints.reference, 200, { redirects: 5 })).text()).toMatch(/scalar/i);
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
    const brotli = await call('anon', 'GET', asset, 200, { headers: { 'Accept-Encoding': 'br' } });
    expect(brotli.headers()['content-encoding']).toBe('br');
    expect(brotli.headers()['cache-control']).toContain('immutable');
    expect(await brotli.text()).toBe(await script.text());
    const raw = await call('anon', 'GET', asset, 200, { headers: { 'Accept-Encoding': 'identity' } });
    expect(raw.headers()['content-encoding']).toBeUndefined();
    expect(await raw.text()).toBe(await script.text());
    const config = await call('anon', 'GET', '/config.js', 200);
    expect(await config.text()).toContain('window.__IMGPROXY_URL__ =');
    expect(config.headers()['cache-control']).toBe('no-cache');
    await call('anon', 'GET', '/missing-file.js', 404);
    await call('anon', 'GET', '/api/unknown', 404);

    expect(await get('anon', '/api/session')).toMatchObject({
      loginEnabled: true, csrfToken: null, user: null, communityLinks: { calendar: 'https://fixtures/calendar' },
    });
    const open = await get('production', '/api/session');
    expect(open).toMatchObject({ loginEnabled: false, user: null, csrfToken: expect.any(String) });
    actors.production.token = open.csrfToken;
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

  test('member submissions create new games without editing a match or choosing another owner', async () => {
    const submit = '/api/Games/submissions';
    const suggestions = submit + '/suggestions';
    const search = submit + '/search';
    const detail = '/api/Games/by-id/{id}';
    const multipart = { Name: 'Member Arcade Submission', Platform: 'Arcade' };
    for (const role of ['anon', 'bot']) {
      for (const endpoint of [submit, suggestions, search]) await call(role, 'GET', endpoint, 401);
      await call(role, 'POST', submit, 401, { multipart });
    }
    expect(await get('production', submit)).toMatchObject({ owner: null, linked: false });
    await call('production', 'POST', submit, 400, { multipart: { ...multipart, AddMe: 'true' } });
    await call('member', 'POST', submit, 400, { multipart, csrf: false });
    // The member's steam_id claim is only a suggestion until an administrator links it.
    expect(await get('member', submit)).toMatchObject({ owner: 'fixture-member', linked: false });
    expect(await get('member', search, { params: { provider: 'steam', title: 'Member Race' } }))
      .toEqual([{ id: 780106, name: 'Member Racer' }]);
    await call('member', 'GET', search, 503, { params: { provider: 'igdb', title: 'Member Race' } });
    const existing = await get('member', '/api/Games/{appid}', { path: { appid: 200 } });
    for (const field of ['ExistingGameId', 'LibrarySource', 'LibraryGameId', 'Owners[0].SteamId',
      'Owners[9].Name', 'OwnerLinks[0].Platform', 'SearchAliases']) {
      await call('member', 'POST', submit, 400, { multipart: { ...multipart, [field]: existing.id } });
    }
    await call('member', 'POST', submit, 409, { multipart: { AppId: '200' } });
    await call('member', 'POST', submit, 400, { multipart: { AppId: '200', Name: 'Replacement' } });
    expect(await get('member', '/api/Games/{appid}', { path: { appid: 200 } })).toEqual(existing);
    const matched = await get('member', suggestions, { params: { appId: 200 } });
    expect(matched).toMatchObject([{ id: existing.id, duplicate: true, reason: 'Same Steam App ID' }]);
    expect(JSON.stringify(matched)).not.toMatch(/76561198|ownedBy|manualOwner|playtimeByUser|ownerPlatforms/i);

    const saves = await Promise.all([1, 2].map(() => call('member', 'POST', submit, [201, 409], { multipart })));
    expect(saves.map(response => response.status()).sort()).toEqual([201, 409]);
    const saved = await saves.find(response => response.status() === 201).json();
    const path = { id: saved.id };
    try {
      expect(await get('member', detail, { path })).toMatchObject({
        ownerCount: 1, manualOwners: [{ name: 'fixture-member' }],
      });
      const publicGame = await get('anon', detail, { path });
      expect(publicGame.ownerCount).toBe(1);
      expect(JSON.stringify(publicGame)).not.toMatch(/fixture-member|manualOwners|76561198/);
      await call('member', 'POST', submit, 409, {
        multipart: { Name: 'Member-Arcade Submission', Platform: 'arcade', AddMe: 'false' },
      });
      await call('member', 'DELETE', detail, 403, { path });
      const body = { expectedRevision: 0, searchAliases: ['Fast Driver'] };
      await call('member', 'POST', detail + '/details', 403, { path, body });
      await call('admin', 'POST', detail + '/details', 204, { path, body });
      expect(await get('member', suggestions, { params: { title: 'fast driver' } }))
        .toMatchObject([{ id: saved.id, reason: 'Matching alias', duplicate: false }]);
    } finally { await call('admin', 'DELETE', detail, 204, { path }); }

    const provider = { AppId: '780106', AddMe: 'false' };
    const imported = await (await call('member', 'POST', submit, 201, { multipart: provider })).json();
    try {
      expect(imported).toMatchObject({ name: 'Member Racer', appid: 780106 });
      await call('member', 'POST', submit, 409, { multipart: { ...provider, AddMe: 'true' } });
      expect(await get('member', detail, { path: { id: imported.id } })).toMatchObject({ ownerCount: 0 });
    } finally { await call('admin', 'DELETE', '/api/Games/{appid}', 204, { path: { appid: 780106 } }); }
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
      expect((await get('member', '/api/catalog', {
        params: { search: 'Manual arcade fixture', hideNoPrice: true, multiOwner: true, owners: firstSteamId },
      })).items).toContainEqual(expect.objectContaining({ id: game.id, manualOwnerNames: ['Local player'] }));
      expect(await get('member', detail, { path })).toMatchObject({
        id: game.id, manualOwners: [{ name: 'Local player', playtimeMinutes: 45 }],
        ownerPlatforms: { [firstSteamId]: ['Arcade'] },
      });
      const publicDetail = await get('anon', detail, { path });
      expect(publicDetail.ownerCount).toBe(2);
      expect(JSON.stringify(publicDetail)).not.toMatch(/Local player|76561198000000001|manualOwners|ownerPlatforms/i);
      expect((await get('anon', detail, { path: { id: other.id } })).ownerCount).toBe(0);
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
      expect((await get('member', detail, { path })).totalPlaytimeMinutes).toBe(90);
      await call('admin', 'POST', route, 200, { multipart });
      expect((await get('member', detail, { path })).totalPlaytimeMinutes).toBe(90);
      await call('admin', 'POST', route, 200, { multipart: { file: file([row(3600)]), steamId: firstSteamId } });
      await call('admin', 'POST', route, 200, { multipart: { file: file([row(1800)]), steamId: secondSteamId } });
      expect((await catalog()).items.map(item => item.id)).toEqual([game.id]);
      expect(await get('member', detail, { path })).toMatchObject({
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
      const body = { name: '$Cleaned Playnite title', expectedRevision: game.editRevision };
      await call('member', 'POST', title, 403, { path, body });
      await call('admin', 'POST', title, 204, { path, body });
      const details = detail + '/details';
      const edit = {
        shortDescription: 'Edited Playnite description', notes: 'Private catalog fixture',
        ownerLinks: [{ steamId: secondSteamId, platform: 'Epic Games Store' }],
      };
      await call('member', 'POST', details, 403, { path, body: { ...edit, expectedRevision: game.editRevision + 1 } });
      await call('admin', 'POST', details, 204, { path, body: { ...edit, expectedRevision: game.editRevision + 1 } });
      await call('admin', 'POST', route, 200, { multipart });
      expect(await get('member', detail, { path })).toMatchObject({
        name: body.name, librarySource: 'GOG', totalPlaytimeMinutes: 120, ...edit,
        ownerPlatforms: { [firstSteamId]: ['GOG'], [secondSteamId]: ['Epic Games Store', 'GOG'] },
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
    const game = () => get('member', '/api/Games/{appid}', { path: { appid: 206 } });
    expect(await (await upload(5400)).json()).toMatchObject({ imported: 1, skipped: 1 });
    const before = await game();
    try {
      expect(before.playtimeByUser[firstSteamId].playtime_forever).toBe(90);
      const edit = async ownerLinks => call('admin', 'POST', '/api/Games/by-id/{id}/details', 204,
        { path: { id: before.id }, body: { ownerLinks, expectedRevision: (await game()).editRevision } });
      await edit([{ steamId: secondSteamId, platform: 'Epic' }, { steamId: firstSteamId, platform: 'GOG' }]);
      const job = await post('admin', '/api/update-jobs', {
        kind: 'libraries', steamIds: [firstSteamId], appIds: [206],
      }, 202);
      await finishJob(job.operationId);
      expect(await game()).toMatchObject({
        id: before.id, name: 'Fixture Imported',
        playtimeByUser: { [firstSteamId]: { playtime_forever: 125 } },
        ownerPlatforms: { [firstSteamId]: ['GOG', 'Steam'], [secondSteamId]: ['Epic'] },
      });
      const stats = await get('member', '/api/Games/{appId}/playtime', { path: { appId: 206 } });
      expect(stats.owner_platforms).toEqual({ [firstSteamId]: ['GOG', 'Steam'], [secondSteamId]: ['Epic'] });
      expect(stats.total_playtime_minutes).toBe(125);
      const progress = await get('member', '/api/steam/games/{appId}/achievement-progress', { path: { appId: 206 } });
      expect(progress).toEqual([expect.objectContaining({ steamId: firstSteamId, status: 'synced', unlocks: [] })]);
      const trace = await (await actors.anon.api.get(`${identity}/observations`)).json();
      expect(trace.filter(entry => entry.kind === 'achievements' && entry.appid === '206'))
        .toEqual([{ kind: 'achievements', appid: '206', steamId: firstSteamId }]);
      await call('admin', 'POST', '/api/Games/by-id/{id}/party-play', 204, {
        path: { id: before.id }, body: { expectedRevision: (await game()).editRevision, partyPlay: { minPlayers: 2, maxPlayers: 2, singleCopy: false, stores: ['Steam', 'Epic'] } },
      });
      const crossplay = await get('anon', '/api/catalog', { params: {
        search: '206', hideNoPrice: false, partyPlayers: 2, partyMode: 'native', partyCrossplay: true,
      } });
      expect(crossplay).toMatchObject({ total: 1, items: [{ appid: 206 }] });
      const shared = async () => (await post('bot', '/api/game-lookup/shared', {
        participants: [firstDiscordId, secondDiscordId], discordIds: true, maxBuyers: 0,
      })).games.map(game => game.appid);
      expect(await shared()).toContain(206);
      await edit([]);
      expect(await shared()).not.toContain(206);
      expect((await game()).ownedBy.steamId).toEqual([firstSteamId]);
      await upload(9000);
      expect((await game()).playtimeByUser[firstSteamId].playtime_forever).toBe(125);
    } finally {
      await call('admin', 'DELETE', '/api/Games/{appid}', 204, { path: { appid: 206 } });
    }
  });

  test('named owners accumulate and stale editor submissions conflict', async () => {
    const game = { Name: 'Manual ownership test', Platform: 'PC' };
    const library = { LibrarySource: 'GOG', LibraryGameId: 'e2e-named-owner' };
    const add = async (name, minutes, target = library) => (await call('admin', 'POST', '/api/Games/manual', 200, {
      multipart: {
        ...game, ...target, 'Owners[0].Name': name,
        ...(minutes === undefined ? {} : { 'Owners[0].PlaytimeMinutes': String(minutes) }),
      },
    })).json();
    const { id } = await add('Alice', 90);
    const path = { id };
    const detail = '/api/Games/by-id/{id}';
    const read = () => get('admin', detail, { path });
    try {
      await add('Bob', 15);
      await add(' bOB ', 15, { ExistingGameId: id });
      await add('ALICE');
      const before = await read();
      expect(before.manualOwners).toEqual([{ name: 'Alice', playtimeMinutes: 90 }, { name: 'Bob', playtimeMinutes: 15 }]);
      expect(before.totalPlaytimeMinutes).toBe(105);
      const expectedRevision = before.editRevision;
      const link = platform => ({ steamId: firstSteamId, platform });
      const edit = (platform, status) => call('admin', 'POST', detail + '/details', status,
        { path, body: { expectedRevision, ownerLinks: [link(platform)] } });
      await edit('Xbox', 204);
      await edit('GOG', 409);
      await call('admin', 'POST', detail + '/title', 409, { path, body: { expectedRevision, name: 'Stale title' } });
      await call('admin', 'POST', detail + '/party-play', 409, { path, body: { expectedRevision, partyPlay: null } });
      expect(await read()).toMatchObject({ name: game.Name, ownerLinks: [link('Xbox')], editRevision: expectedRevision + 1 });
      await call('admin', 'POST', detail + '/details', 204,
        { path, body: { expectedRevision: expectedRevision + 1, removeNamedOwners: ['Bob'] } });
      expect(await read()).toMatchObject({ totalPlaytimeMinutes: 90, manualOwners: [{ name: 'Alice', playtimeMinutes: 90 }] });
    } finally {
      await call('admin', 'DELETE', detail, 204, { path });
    }
  });

  test('merge preview, mod-only play, canonical lookup and undo share one catalog', async () => {
    const alpha = await get('admin', '/api/Games/{appid}', { path: { appid: 200 } });
    const alias = await get('admin', '/api/Games/{appid}', { path: { appid: 201 } });
    const pair = { sourceId: alias.id, targetId: alpha.id };
    await call('member', 'POST', '/api/Games/merge-preview', 403, { body: [pair] });
    const preview = await post('admin', '/api/Games/merge-preview', [pair]);
    expect(preview.titles[0]).toMatchObject({ name: alpha.name, owners: 2, minutes: 120 });
    const path = { id: alias.id };
    const settings = '/api/Games/by-id/{id}/party-play';
    await call('admin', 'POST', settings, 204, { path, body: { expectedRevision: alias.editRevision,
      partyPlay: { singleCopy: true, mod: { minPlayers: 2, maxPlayers: 2, name: 'Twin', allPlayers: false } } } });
    const matches = async mods => (await post('bot', '/api/game-lookup/shared', {
      participants: [firstSteamId, secondSteamId], mods,
    })).games;
    try {
      expect((await matches('only')).find(game => game.id === alias.id)).toMatchObject({
        mode: { mod: { name: 'Twin' } }, hostSteamId: firstSteamId,
      });
      expect((await matches('off')).some(game => game.id === alias.id)).toBeFalsy();
      await call('admin', 'POST', '/api/Games/merge', 204, { body: { ...pair, expectedRevision: preview.revision } });
      const history = await get('admin', '/api/Games/merge-history');
      const undo = { expectedRevision: history.revision, revision: history.items[0].revision };
      try {
        expect(history.items[0]).toMatchObject({ source: alias.name, target: alpha.name, canUndo: true });
        const party = async params => get('anon', '/api/catalog', { params: { search: 'Fixture Al', ...params } });
        const moddedCatalog = await party({ partyPlayers: 2, partyMode: 'modded', partySingleCopy: true, partyConnection: 'online' });
        expect(moddedCatalog).toMatchObject({ total: 1, items: [{ id: alpha.id }] });
        expect(moddedCatalog.unfilteredTotal).toBeGreaterThan(1);
        expect((await party({ partyPlayers: 3, partyMode: 'native' })).total).toBe(1);
        for (const params of [
          { partyPlayers: 3, partyMode: 'modded' },
          { partyPlayers: 3, partySingleCopy: true },
          { partyConnection: 'lan' },
          { partyCrossplay: true },
        ]) expect(await party(params)).toMatchObject({ total: 0, items: [] });
        await call('anon', 'GET', '/api/catalog', 400, { params: { partyPlayers: 1 } });
        await call('anon', 'GET', '/api/catalog', 400, { params: { partyMode: 'unknown' } });
        expect((await get('bot', '/api/game-lookup', { params: { appId: 201 } })).game)
          .toMatchObject({ id: alpha.id, name: alpha.name, matchedAppId: 201, bestOffer: { store: 'GOG', price: { final: 999 } } });
        const selected = await get('anon', '/api/Games/{appid}', { path: { appid: 201 } });
        expect(selected).toMatchObject({ id: alpha.id, matchedAppId: 201, appid: 200,
          steamOffer: { price: { final: 1299 }, url: 'https://store.steampowered.com/app/201' } });
        for (const sort of ['owners', 'name', 'appid', 'price', 'discount', 'lastModified']) {
          const byName = await get('anon', '/api/catalog', { params: { search: 'Alpine', sort } });
          expect(byName, sort).toMatchObject({ total: 1, unfilteredTotal: 56 });
          expect(byName.items).toMatchObject([{ id: alpha.id, priceOverview: { final: 1999 } }]);
          const byEdition = await get('anon', '/api/catalog', { params: { search: '201', sort, onlyOnSale: true } });
          expect(byEdition, sort).toMatchObject({ total: 1, unfilteredTotal: 56 });
          expect(byEdition.items).toMatchObject([{ id: alpha.id, priceStore: 'GOG', priceOverview: { final: 999 } }]);
          const combined = await get('member', '/api/catalog', { params: {
            genres: 'Adventure', owners: secondSteamId, multiOwner: true, sort, descending: false,
          } });
          expect(combined, sort).toMatchObject({ total: 1, items: [{ id: alpha.id }] });
        }
        const exact = (await get('anon', '/api/catalog', { params: { search: '201' } })).items;
        expect(exact).toMatchObject([{ id: alpha.id, matchedAppId: 201, priceStore: 'GOG', priceOverview: { final: 999 },
          priceExpiry: expect.any(String), partyPlay: { mod: { name: 'Twin' } } }]);
        expect((await get('anon', '/api/catalog', { params: { search: '200' } })).items)
          .toMatchObject([{ id: alpha.id, priceOverview: { final: 1999 } }]);
        expect((await get('anon', '/api/catalog', { params: { genres: 'Adventure', search: 'Alpine' } })).items)
          .toMatchObject([{ id: alpha.id, mergedAppIds: [201] }]);
        expect((await get('bot', '/api/game-lookup/random', { params: { genre: 'Adventure' } })).game.id).toBe(alpha.id);
        expect((await matches('include')).filter(game => [alpha.id, alias.id].includes(game.id)))
          .toMatchObject([{ id: alpha.id, mode: { mod: null } }]);
        const secondary = selected.editions.find(edition => edition.id === alias.id);
        expect(secondary).toMatchObject({ editRevision: alias.editRevision + 1, partyPlay: { mod: { name: 'Twin' } } });
        const modded = await post('bot', '/api/game-lookup/shared', {
          participants: [firstSteamId, secondSteamId], mods: 'only',
        });
        expect(modded.games.find(game => game.id === alpha.id))
          .toMatchObject({ editionId: alias.id, mode: { edition: 'Fixture Alpine (Steam 201)' } });
        const plan = { players: [firstSteamId, secondSteamId], size: 2, mods: 'only', checkPicks: [alpha.id] };
        const planned = await post('member', '/api/party/plan', plan);
        const match = { id: alpha.id, editionId: alias.id };
        expect(planned.items.find(item => item.id === alpha.id)).toMatchObject(match);
        expect(planned.checkedPicks).toMatchObject([match]);
        const shortlist = '/api/party/shortlists';
        await call('member', 'POST', shortlist, 409, { body: { plan, games: [alias.id] } });
        const shared = await post('member', shortlist, { plan, games: [alpha.id] });
        expect(shared.items).toMatchObject([{ gameId: alias.id, name: alpha.name }]);
        expect(await get('bot', shortlist)).toEqual(shared);
        await writeFile('/artifacts/merged-contracts.json', JSON.stringify({ selected, modded }));
        const revision = secondary.editRevision;
        const body = { expectedRevision: revision, partyPlay: secondary.partyPlay };
        await call('admin', 'POST', settings, 409, { path, body });
        await call('admin', 'POST', settings, 409, { path, body: { ...body, expectedRootId: alpha.id,
          partyPlay: { ...secondary.partyPlay, editionIds: ['000000000000000000000000'] } } });
        await call('admin', 'POST', settings, 204, { path, body: { ...body, expectedRootId: alpha.id,
          partyPlay: { solo: true, singleCopy: false } } });
        await call('admin', 'POST', settings, 409, { path, body: { ...body, expectedRootId: alpha.id } });
        expect((await matches('only')).some(game => game.id === alpha.id)).toBeFalsy();
        await call('member', 'POST', shortlist, 409, { body: { plan, games: [alpha.id] } });
        expect(await get('member', shortlist)).toEqual(shared);
        await call('admin', 'POST', '/api/Games/undo-merge', 409, { body: { ...undo, expectedRevision: history.revision + 1 } });
      } finally {
        await call('admin', 'POST', '/api/Games/undo-merge', 204, { body: undo });
      }
      expect((await get('bot', '/api/game-lookup', { params: { appId: 201 } })).game.name).toBe(alias.name);
    } finally {
      const restored = await get('admin', '/api/Games/{appid}', { path: { appid: 201 } });
      const body = { expectedRevision: restored.editRevision, partyPlay: alias.partyPlay ?? null };
      await call('admin', 'POST', settings, 409, { path, body: { ...body, expectedRootId: alpha.id } });
      await call('admin', 'POST', settings, 204, { path, body });
    }
  });

  test('merging two groups and undoing preserves the right copies, names, artwork and times', async () => {
    const records = [];
    const undoStack = [];
    const detail = '/api/Games/by-id/{id}';
    const read = id => get('member', detail, { path: { id } });
    const title = 'Multi edition fixture';
    const search = (search = title, options = {}) =>
      get('member', '/api/catalog', { params: { search, sort: 'name', descending: false, ...options } });
    const add = async (name, owner, minutes, steamId) => {
      const multipart = {
        Name: title + ' ' + name, Platform: 'Arcade',
        'Owners[0].Name': owner, 'Owners[0].PlaytimeMinutes': String(minutes),
        ...(steamId ? { 'Owners[1].SteamId': steamId } : {}),
        ...(name === 'A' ? { Cover: coverPng } : {}),
      };
      const game = await (await call('admin', 'POST', '/api/Games/manual', 201, { multipart })).json();
      records.push(game.id);
      return game;
    };
    const merge = async (source, target) => {
      const pair = { sourceId: source.id, targetId: target.id };
      const preview = await post('admin', '/api/Games/merge-preview', [pair]);
      await call('admin', 'POST', '/api/Games/merge', 204, { body: { ...pair, expectedRevision: preview.revision } });
      undoStack.push(preview.revision + 1);
      return preview.titles[0];
    };
    const undo = async () => {
      const history = await get('admin', '/api/Games/merge-history');
      await call('admin', 'POST', '/api/Games/undo-merge', 204, {
        body: { revision: undoStack.at(-1), expectedRevision: history.revision },
      });
      undoStack.pop();
    };
    try {
      const a = await add('A', 'Alex', 5, firstSteamId);
      const b = await add('B', 'Jordan', 10);
      const c = await add('C', 'ALEX', 20);
      const d = await add('D', 'Sam', 40, secondSteamId);
      await call('admin', 'POST', '/api/Games/by-id/{id}/party-play', 204, {
        path: { id: b.id },
        body: { expectedRevision: b.editRevision, partyPlay: { solo: true, singleCopy: false } },
      });
      await merge(b, a);
      await merge(d, c);
      const unverified = await search(title, { partyMode: 'unverified' });
      expect(unverified).toMatchObject({ total: 1, items: [{ id: c.id }] });
      const before = await search();
      expect(before).toMatchObject({ total: 2, items: [
        { id: a.id, editionCount: 1, manualOwnerNames: ['Alex', 'Jordan'] },
        { id: c.id, editionCount: 1, manualOwnerNames: ['ALEX', 'Sam'] },
      ] });
      // Compare totals across the editions, including manually recorded minutes.
      for (const descending of [true, false]) {
        const ordered = await search(title, { sort: 'playtime', descending });
        expect(ordered.items.map(game => game.id)).toEqual(descending ? [c.id, a.id] : [a.id, c.id]);
      }
      expect(await merge(c, a)).toMatchObject({ owners: 5, minutes: 75 });
      const combined = await search(d.name, { owners: secondSteamId, multiOwner: true });
      expect(combined).toMatchObject({ total: 1, items: [{
        id: a.id, editionCount: 3, headerImage: a.headerImage, editRevision: a.editRevision,
        ownedBy: { steamId: expect.arrayContaining([firstSteamId, secondSteamId]) },
      }] });
      expect(combined.items[0].manualOwnerNames.sort()).toEqual(['Alex', 'Jordan', 'Sam']);
      const combinedDetail = await read(d.id);
      expect(combinedDetail).toMatchObject({ id: a.id, totalPlaytimeMinutes: 75 });
      expect(combinedDetail.manualOwners).toContainEqual({ name: 'Alex', playtimeMinutes: 25 });
      const history = await get('admin', '/api/Games/merge-history');
      await call('admin', 'POST', '/api/Games/undo-merge', 409, {
        body: { revision: undoStack[0], expectedRevision: history.revision },
      });
      await undo();
      expect(await search()).toEqual(before);
      expect(await read(b.id)).toMatchObject({ id: a.id, totalPlaytimeMinutes: 15 });
      expect(await read(d.id)).toMatchObject({ id: c.id, totalPlaytimeMinutes: 60 });
    } finally {
      while (undoStack.length) await undo();
      for (const id of records) await call('admin', 'DELETE', detail, 204, { path: { id } });
    }
  });

  test('catalog search, paging, filters, detail and playtime', async () => {
    const page = await get('anon', '/api/catalog');
    expect(page).toMatchObject({ total: 57, unfilteredTotal: 57, hasMore: true });
    expect(page.items).toHaveLength(48);
    const next = await get('anon', '/api/catalog', { params: { page: 2, includeTotal: false } });
    expect(next).toMatchObject({ total: null, unfilteredTotal: null, hasMore: false });
    expect(next.items).toHaveLength(9);
    const byPlaytime = await get('anon', '/api/catalog', { params: { sort: 'playtime' } });
    expect(byPlaytime.items[0].appid).toBe(200);
    const leastPlayed = await get('anon', '/api/catalog', { params: { sort: 'playtime', descending: false } });
    expect(leastPlayed.items.some(game => game.appid === 200)).toBe(false);
    expect(new Set([...page.items, ...next.items].map(item => item.id)).size).toBe(57);
    const byPrice = await get('anon', '/api/catalog', {
      params: { sort: 'price', descending: false, search: 'Fixture', onlyOnSale: true },
    });
    expect(byPrice.items.map(item => item.priceOverview.final)).toEqual([799, 899, 999, 1999]);
    expect(byPrice.items[2]).toMatchObject({ appid: 201, priceStore: 'GOG' });
    const byDiscount = await get('anon', '/api/catalog', { params: { sort: 'discount', search: 'Fixture' } });
    expect(byDiscount.items.filter(row => row.priceOverview).map(row => row.priceOverview.discountPercent))
      .toEqual([65, 60, 60, 20, 0]);
    const filtered = await get('member', '/api/catalog', {
      params: { genres: 'Action', categories: 'Multi-player', owners: [firstSteamId, secondSteamId], onlyOnSale: true },
    });
    expect(filtered).toMatchObject({ total: 1, unfilteredTotal: 57 });
    expect(filtered.items.map(game => game.appid)).toEqual([200]);
    expect((await get('anon', '/api/catalog', { params: { search: 200 } })).items[0].name).toBe('Fixture Alpha');
    expect((await get('anon', '/api/catalog', { params: { search: '.*' } })).items).toEqual([]);
    expect((await get('anon', '/api/catalog/revision')).revision).toMatch(/^[0-9a-f]{32}$/);
    const featured = await get('anon', '/api/catalog/featured');
    expect(featured).toHaveLength(4);
    expect(featured[0].appid).toBe(200);
    expect(await get('member', '/api/catalog/filters')).toMatchObject({
      genres: ['Action', 'Adventure'], owners: [firstSteamId, secondSteamId], categories: ['Multi-player'],
    });
    for (const key of ['owner', 'owners']) {
      await call('anon', 'GET', '/api/catalog', 401, { params: { [key]: firstSteamId } });
    }
    await call('anon', 'GET', '/api/catalog/owners', 401);
    await call('anon', 'GET', '/api/Games/{appId}/playtime', 401, { path: { appId: 200 } });
    expect(await get('anon', '/api/catalog/filters')).not.toHaveProperty('owners');
    for (const body of [page, featured, await get('anon', '/api/Games/{appid}', { path: { appid: 200 } })]) {
      expect(JSON.stringify(body)).not.toMatch(/ownedBy|manualOwner|ownerLinks|ownerPlatforms|playtimeByUser|76561198/i);
    }
    for (const role of ['anon', 'member', 'admin', 'production']) {
      const games = (await get(role, '/api/catalog', { params: { search: 'Fixture' } })).items;
      for (const [appid, ownerCount] of [[200, 2], [201, 1], [202, 0]]) {
        expect(games.find(game => game.appid === appid).ownerCount).toBe(ownerCount);
        expect((await get(role, '/api/Games/{appid}', { path: { appid } })).ownerCount).toBe(ownerCount);
      }
    }
    const labels = await get('member', '/api/catalog/owners');
    expect(labels).toContainEqual({ steamId: firstSteamId, username: 'First fixture player' });
    expect(labels.every(label => !('discordId' in label))).toBe(true);

    await call('anon', 'GET', '/api/Games', 401);
    await call('member', 'GET', '/api/Games', 403);
    const list = await call('admin', 'GET', '/api/Games', 200, {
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
    expect(await get('member', '/api/Games/{appId}/playtime', { path: { appId: 200 } })).toMatchObject({
      total_playtime_minutes: 120, total_playtime_formatted: '2h',
    });
    await call('member', 'GET', '/api/Games/{appId}/playtime', 404, { path: { appId: 999 } });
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

    await call('member', 'POST', '/api/Games/get-usernames', 403, { body: [firstSteamId] });
    expect(await post('bot', '/api/Games/get-usernames', [firstSteamId, 'unknown', firstSteamId])).toMatchObject({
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

  test('Discord-only mappings rename quote bylines and can gain Steam later', async () => {
    const route = '/api/Games/add-or-update-user-mapping';
    const guildId = '200000000000000094';
    const discordId = '1000000000000000094';
    const mapping = { discordId, username: 'Quote contributor' };
    const accountRows = async () => (await get('admin', '/api/Games/get-all-usernames'))
      .filter(row => row.discordId === discordId);
    for (const body of [{ username: 'No IDs', steamId: ' ', discordId: ' ' },
      { ...mapping, discordId: 'bad-id' }, { ...mapping, steamId: '123' }]) {
      await call('admin', 'POST', route, 400, { body });
    }
    await call('admin', 'POST', route, 409, { body: { ...mapping, discordId: firstDiscordId } });
    const quote = await post('bot', '/api/Quotes', {
      guildId, messageId: '300000000000000094', quoteText: 'A historical quote',
      discordUserId: discordId, submitter: 'Old byline', quotedPersons: ['Someone else'],
    }, 201);
    try {
      await post('admin', route, mapping);
      expect((await get('member', '/api/Quotes/filters', { params: { guildId } })).submitters).toEqual([mapping.username]);
      const second = { username: 'Second contributor', discordId: '1000000000000000096' };
      await post('admin', route, second);
      await post('admin', route, { ...mapping, steamId: '  ', nickname: 'New byline' });
      await post('admin', route, { ...mapping, steamId: null, nickname: 'New byline' });
      expect(await accountRows()).toMatchObject([{ steamId: null, nickname: 'New byline', canLinkAsAlt: false }]);
      expect(await get('admin', '/api/Games/get-all-usernames'))
        .toContainEqual(expect.objectContaining({ ...second, steamId: null }));
      const grouped = await get('member', '/api/Quotes/page', {
        params: { guildId, submitters: 'New byline', groupBy: 'submitter' },
      });
      expect(grouped.items).toMatchObject([{ id: quote.id, submitter: 'New byline', group: { label: 'New byline' } }]);
      expect((await get('bot', '/api/Quotes/random', { params: { guildId } })).submitter).toBe('New byline');
      expect((await get('member', '/api/catalog/owners')).every(row => row.steamId && row.username !== 'New byline')).toBe(true);
      expect((await get('member', '/api/steam/wishlists')).accounts.every(row => row.steamId && row.name !== 'New byline')).toBe(true);
      expect(await post('bot', '/api/game-lookup/shared', {
        participants: [discordId, firstDiscordId], discordIds: true,
      })).toMatchObject({ unresolved: [discordId], users: [{ steamId: firstSteamId }] });

      await call('admin', 'POST', route, 409, { body: { ...mapping, steamId: firstSteamId } });
      const steamId = '76561198000000094';
      await post('admin', route, { ...mapping, steamId, nickname: 'New byline' });
      expect(await accountRows()).toMatchObject([{ steamId, nickname: 'New byline' }]);
      expect(await get('member', '/api/catalog/owners')).toContainEqual({ steamId, username: 'New byline' });
      await call('admin', 'POST', route, 409, { body: mapping });
      expect(await accountRows()).toMatchObject([{ steamId, nickname: 'New byline' }]);
    } finally {
      await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: { id: quote.id } });
    }
  });

  test('alternate Steam accounts combine ownership and playtime until unlinked', async () => {
    const alternate = '76561198000000091';
    const primaryRoute = '/api/Games/accounts/{steamId}/primary';
    const path = { steamId: alternate };
    const link = { primarySteamId: firstSteamId };
    const unlink = () => call('admin', 'PUT', primaryRoute, 204, { path, body: { primarySteamId: null } });
    const detail = '/api/Games/by-id/{id}';
    const titles = [];
    let linked = false;

    async function create(name, owners) {
      const multipart = { Name: name, Platform: 'GOG' };
      owners.forEach(([steamId, minutes], index) => {
        multipart[`Owners[${index}].SteamId`] = steamId;
        multipart[`Owners[${index}].PlaytimeMinutes`] = String(minutes);
      });
      const game = await (await call('admin', 'POST', '/api/Games/manual', 201, { multipart })).json();
      titles.push(game.id);
      return game;
    }

    await post('admin', '/api/Games/add-or-update-user-mapping', { steamId: alternate, username: 'Fixture alt' });
    await call('member', 'PUT', primaryRoute, 403, { path, body: link });
    await call('admin', 'PUT', primaryRoute, 400, { path, body: link, csrf: false });
    await call('admin', 'PUT', primaryRoute, 400, { path, body: { primarySteamId: alternate } });
    const combined = await create('Alternate account rollup fixture', [[firstSteamId, 30], [alternate, 75]]);
    try {
      const shared = await create('Alternate-only multiplayer fixture', [[alternate, 5], [secondSteamId, 25]]);
      await call('admin', 'POST', detail + '/party-play', 204, {
        path: { id: shared.id }, body: { expectedRevision: shared.editRevision,
          partyPlay: { minPlayers: 2, maxPlayers: 2, stores: ['GOG'] } },
      });
      const read = () => get('member', detail, { path: { id: combined.id } });
      const multiOwner = () => get('anon', '/api/catalog', { params: { search: combined.name, multiOwner: true } });
      const roster = { participants: [firstDiscordId, secondDiscordId], discordIds: true };
      const voice = () => post('bot', '/api/game-lookup/shared', { ...roster, store: 'GOG' });
      expect((await multiOwner()).total).toBe(1);
      expect((await voice()).games.some(game => game.id === shared.id)).toBe(false);

      await call('admin', 'PUT', primaryRoute, 204, { path, body: link });
      linked = true;
      await call('admin', 'PUT', primaryRoute, 400, { path, body: {} });
      expect(await get('admin', '/api/Games/get-all-usernames')).toContainEqual(expect.objectContaining({
        steamId: alternate, primarySteamId: firstSteamId,
      }));
      const ownerOptions = await get('member', '/api/catalog/owners');
      expect(ownerOptions.some(owner => owner.steamId === alternate)).toBe(false);
      const game = await read();
      expect(game.ownedBy.steamId).toEqual([firstSteamId]);
      expect(Object.keys(game.playtimeByUser)).toEqual([firstSteamId]);
      expect(game).toMatchObject({ totalPlaytimeMinutes: 105, playtimeByUser: { [firstSteamId]: { playtime_forever: 105 } } });
      const lookup = await get('bot', '/api/game-lookup', { params: { name: combined.name } });
      expect(lookup.game.ownedBy.steamId).toEqual([firstSteamId]);
      expect(lookup.ownerLabels).toEqual({ [firstSteamId]: 'First fixture player' });
      expect((await multiOwner()).total).toBe(0);
      const filtered = await get('member', '/api/catalog', { params: { search: shared.name, owners: [firstSteamId, alternate] } });
      expect(filtered.items.map(game => game.id)).toEqual([shared.id]);

      const party = await voice();
      expect(party).toMatchObject({ partySize: 2, unresolved: [] });
      expect(party.users.map(user => user.steamId).toSorted()).toEqual([firstSteamId, secondSteamId]);
      const match = party.games.find(game => game.id === shared.id);
      expect(match?.ownerSteamIds.toSorted()).toEqual([firstSteamId, secondSteamId]);
      const duplicates = await post('bot', '/api/game-lookup/shared', { participants: [firstSteamId, alternate] });
      expect(duplicates).toMatchObject({ partySize: 1, unresolved: [], games: [] });

      await unlink();
      linked = false;
      const restored = await read();
      expect(restored.ownedBy.steamId.toSorted()).toEqual([firstSteamId, alternate]);
      expect(restored).toMatchObject({ totalPlaytimeMinutes: 105, playtimeByUser: {
        [firstSteamId]: { playtime_forever: 30 }, [alternate]: { playtime_forever: 75 },
      } });
      expect((await multiOwner()).total).toBe(1);
      expect((await voice()).games.some(game => game.id === shared.id)).toBe(false);
    } finally {
      if (linked) await unlink();
      for (const id of titles) await call('admin', 'DELETE', detail, 204, { path: { id } });
    }
  });

  test('wishlist overlap uses synced lists and delivers one private alert per eligible price', async () => {
    const path = '/api/wishlist-deals';
    const alerts = path + '/alerts';
    await call('anon', 'GET', path, 401);
    const shared = await get('member', path, { params: { shared: true, sales: true, store: 'Steam' } });
    expect(shared).toMatchObject({ total: 1, currency: 'USD', items: [{ appId: 200, offers: [{ compatible: true, fresh: true }] }] });
    expect(shared.items[0].interested).toHaveLength(2);
    expect(JSON.stringify(shared)).not.toContain(firstSteamId);
    expect((await get('member', path, { params: { search: 'not yet' } })).items[0]).toMatchObject({ inCatalog: false, offers: [] });
    const initial = await get('member', alerts);
    expect(initial.settings.enabled).toBe(false);
    expect(initial.settings.discordDm).toBe(false);
    await call('bot', 'DELETE', alerts + '/discord', 401);
    await call('anon', 'DELETE', alerts + '/discord', 401);
    await call('member', 'DELETE', alerts + '/discord', 400, { csrf: false });
    await call('member', 'DELETE', alerts + '/discord', 204);
    for (const actor of ['anon', 'member', 'admin', 'production']) {
      await call(actor, 'POST', alerts + '/discord/claim', 401);
      await call(actor, 'POST', alerts + '/discord/complete', 401, { body: {} });
    }
    await call('bot', 'POST', alerts + '/discord/claim', 204);
    await call('bot', 'POST', alerts + '/discord/complete', 400, { body: {} });
    await call('bot', 'POST', alerts + '/discord/complete', 409,
      { body: { token: '0'.repeat(32), outcome: 'sent' } });
    expect(initial).toMatchObject({ currentCurrency: 'USD', currentCountry: 'us', settings: { country: 'us' } });
    const body = { ...initial.settings, enabled: true, targets: [{ appId: 200, amount: 1999 }, { appId: 201, amount: 1400 }] };
    await call('member', 'PUT', alerts, 400, { body: { ...body, quietFrom: 100 } });
    await call('member', 'PUT', alerts, 400, { body: { ...body, currency: 'CAD' } });
    await call('member', 'PUT', alerts, 400, { body: { ...body, country: 'ec' } });
    const saved = await (await call('member', 'PUT', alerts, 200, { body })).json();
    expect(saved.inbox).toHaveLength(1);
    await call('bot', 'POST', alerts + '/discord/claim', 204);
    expect(saved.inbox[0]).toMatchObject({ appId: 200, amount: 1999, store: 'Steam', country: 'us' });
    await writeFile('/artifacts/wishlist-contracts.json', JSON.stringify({ deals: shared, watch: saved }));
    await call('member', 'PUT', alerts, 409, { body });
    const again = await (await call('member', 'PUT', alerts, 200, { body: saved.settings })).json();
    expect(again.inbox).toEqual(saved.inbox);
    expect((await get('admin', alerts)).inbox).toEqual([]);
    await call('member', 'PUT', alerts, 200, { body: { ...again.settings, enabled: false, targets: [] } });
  });

  test('platform registry preview is revisioned and disabled profile handles survive scans and edits', async () => {
    const path = '/api/platforms';
    const preview = path + '/preview';
    const read = () => get('admin', path + '/admin');
    const original = await read();
    const exposed = await get('anon', path);
    expect(exposed).not.toHaveProperty('labels');
    expect(exposed.entries.filter(item => item.showOnProfile).map(item => item.id)).toEqual(
      expect.arrayContaining(['nintendo', 'meta', 'epic', 'battlenet', 'steam', 'discord', 'gog', 'plex', 'playstation', 'xbox']));
    for (const [actor, expected] of [['anon', 401], ['member', 403], ['bot', 401]]) {
      await call(actor, 'GET', path + '/admin', expected);
      await call(actor, 'POST', preview, expected, { body: { revision: original.revision, entries: [] } });
      await call(actor, 'PUT', path, expected, { body: { token: 'example' } });
    }
    const proposed = original.entries.map(entry => entry.id === 'epic'
      ? { ...entry, aliases: entry.aliases.filter(alias => alias !== 'EGS') }
      : entry.id === 'nintendo' ? { ...entry, showOnProfile: false } : entry);
    const body = { revision: original.revision, entries: proposed };
    await call('admin', 'POST', preview, 400, { csrf: false, body });
    await call('admin', 'POST', preview, 400, { body: {
      revision: original.revision,
      entries: original.entries.concat({ id: 'duplicate', name: 'e.g.s', source: true }),
    } });
    const before = await get('member', '/api/profile');
    const handles = {
      nintendo: { username: '0000-0123-0456' }, epic: { username: 'Player.01', url: 'https://example.org/epic' },
      meta: { url: 'https://example.org/meta' }, battlenet: { username: 'Player#0001' },
    };
    const save = async (revision, platforms) => (await call('member', 'PUT', '/api/profile', 200,
      { body: { displayName: before.displayName, revision, platforms } })).json();
    const scan = async () => {
      const file = { name: 'review.csv', mimeType: 'text/csv', buffer: Buffer.from(
        'Name,Sources,Platforms\nHidden,EGS,Retro Scan System\nHidden,EGS,Retro Scan System\nMissing,,Unseen Platform\n') };
      return (await call('admin', 'POST', '/api/Games/playnite', 200, { multipart: { scanOnly: 'true', file } })).json();
    };
    let restore = false;
    try {
      const profile = await save(before.revision, handles);
      expect(profile.platforms).toMatchObject(handles);
      const first = await post('admin', preview, body);
      const second = await post('admin', preview, body);
      expect(first.handles).toBeGreaterThanOrEqual(1);
      await call('admin', 'PUT', path, 200, { body: { token: first.token } });
      restore = true;
      await call('admin', 'PUT', path, 409, { body: { token: second.token } });
      await call('admin', 'POST', preview, 409, { body });
      expect((await get('member', '/api/profile')).platforms.nintendo).toBeUndefined();
      const changed = await save(profile.revision, { ...handles, nintendo: { username: 'discard' }, epic: { username: 'Edited' } });
      expect(changed.platforms.nintendo).toBeUndefined();
      expect(await scan()).toMatchObject({ rows: 3, platforms: 2, sources: 1 });
      await scan();
      const current = await read();
      expect(current.labels.filter(item => item.label === 'EGS' && item.platform === 'Retro Scan System'))
        .toMatchObject([{ games: 1, entryId: null }]);
      expect(current.labels.find(item => item.label === 'Unseen Platform')).toMatchObject({ games: 1, entryId: null });
      const undo = await post('admin', preview, { revision: current.revision, undo: true });
      await call('admin', 'PUT', path, 200, { body: { token: undo.token } });
      restore = false;
      expect((await get('member', '/api/profile')).platforms).toMatchObject({
        nintendo: handles.nintendo, epic: { username: 'Edited' }, battlenet: handles.battlenet, meta: handles.meta,
      });
      expect((await read()).labels.find(item => item.label === 'EGS')).toMatchObject({ entryId: 'epic' });
    } finally {
      if (restore) {
        const undo = await post('admin', preview, { revision: (await read()).revision, undo: true });
        await call('admin', 'PUT', path, 200, { body: { token: undo.token } });
      }
      await save((await get('member', '/api/profile')).revision, before.platforms);
    }
  });

  test('member profile editing is private, revisioned and independent from synced account IDs', async () => {
    const path = '/api/profile';
    for (const actor of ['anon', 'bot', 'production']) await call(actor, 'GET', path, 401);
    const original = await get('member', path);
    const admin = await get('admin', path);
    const mappings = await get('admin', '/api/Games/get-all-usernames');
    expect(admin.id).not.toBe(original.id);
    expect(original.accounts).toBeUndefined();
    expect(original.connections).toMatchObject({ suggestedSteamId: firstSteamId, links: [] });
    expect(admin.accounts).toBeUndefined();
    const body = { revision: original.revision, displayName: 'New fixture name', platforms: {
      steam: { username: 'Even a different username', url: 'https://example.com/p/one' },
      discord: { username: 'Friendly Name' }, gog: { url: 'https://example.com/p/two' },
    } };
    for (const extra of [{ id: admin.id }, { isAdmin: true }, { subject: 'someone' },
      { platforms: { steam: { steamId: firstSteamId } } }, { platforms: { xbox: { url: 'javascript:alert(1)' } } }]) {
      await call('member', 'PUT', path, 400, { body: { ...body, ...extra } });
    }
    const updated = await (await call('member', 'PUT', path, 200, { body })).json();
    expect(updated).toMatchObject({ id: original.id, displayName: body.displayName, platforms: body.platforms });
    await call('member', 'PUT', path, 409, { body });
    const directory = '/api/profile/members';
    const search = name => get('admin', directory, { params: { name } });
    expect((await search(body.displayName)).members).toEqual([]);
    const published = await (await call('member', 'PUT', path, 200, { body: {
      ...body, revision: updated.revision, platforms: {
        ...body.platforms, steam: { ...body.platforms.steam, shared: true },
      },
    } })).json();
    for (const actor of ['anon', 'bot', 'production']) await call(actor, 'GET', directory, 401);
    const result = await call('admin', 'GET', directory, 200, { params: { name: 'FIXTURE NAME' } });
    expect(result.headers()['cache-control']).toContain('no-store');
    expect(await result.json()).toEqual({
      members: [{ displayName: body.displayName, platforms: { steam: body.platforms.steam } }], hasMore: false,
    });
    for (const name of ['.*', 'Friendly Name', 'member@example.test'])
      expect((await search(name)).members).toEqual([]);
    const hidden = await (await call('member', 'PUT', path, 200, {
      body: { ...body, revision: published.revision },
    })).json();
    expect((await search(body.displayName)).members).toEqual([]);
    await call('member', 'PUT', path, 200, { body: { ...body, revision: hidden.revision, platforms: {} } });
    expect((await get('member', path)).platforms).toEqual({});
    expect(await get('admin', path)).toEqual(admin);
    expect(await get('admin', '/api/Games/get-all-usernames')).toEqual(mappings);
  });

  test('one administrator can approve their own and other links while ownership stays exclusive', async () => {
    const url = '/api/profile/connections';
    const review = url + '/review';
    const profile = role => get(role, '/api/profile');
    const sessions = {};
    const parties = ['member', 'guest', 'admin'];
    for (const role of parties) sessions[role] = (await get(role, '/api/session')).sessionId;
    const change = async (role, action, provider, accountId, expected = 204, extra = {}) =>
      call(role, 'POST', url, expected, { body: {
        sessionId: sessions[role], revision: (await profile(role)).connections.revision,
        action, provider, accountId, ...extra,
      } });
    const queue = () => get('admin', review);
    const row = async role => (await queue()).find(item => item.login === 'fixture-' + role);
    const decision = async (role, provider, action = 'approve') => {
      const pending = await row(role);
      const link = pending.links.find(item => item.provider === provider);
      const personal = (await profile(role)).connections.links.find(item => item.provider === provider);
      expect(personal.accountId).toBe(link.accountId);
      for (const view of [link, personal]) {
        expect(view).not.toHaveProperty('code');
        expect(view).not.toHaveProperty('expiresAt');
      }
      return { memberId: pending.memberId, revision: pending.revision, group: link.group,
        provider, accountId: link.accountId, confirmed: true, action, sessionId: sessions.admin };
    };
    const decide = (body, expected = 204) => call('admin', 'POST', review, expected, { body });
    const alternate = '76561198000000091';
    const discordOnly = '1000000000000000096';
    const mapping = '/api/Games/add-or-update-user-mapping';
    const primary = primarySteamId => call('admin', 'PUT', '/api/Games/accounts/{steamId}/primary', 204, {
      path: { steamId: alternate }, body: { primarySteamId },
    });
    const game = () => get('member', '/api/Games/{appid}', { path: { appid: 200 } });
    const plan = () => post('member', '/api/party/plan', {
      players: [firstSteamId, secondSteamId], size: 2, systems: ['Windows', 'Linux'],
    });
    const voice = () => post('bot', '/api/game-lookup/shared', {
      participants: [firstDiscordId, secondDiscordId], discordIds: true,
    });
    const bylines = async () => (await get('member', '/api/Quotes/filters', { params: { guildId: '200000000000000001' } })).submitters;

    for (const role of ['anon', 'bot', 'production']) {
      await call(role, 'GET', review, 401);
      await call(role, 'POST', url, 401, { body: {} });
    }
    await call('member', 'GET', review, 403);
    await call('member', 'POST', review, 403, { body: {} });
    await call('member', 'POST', url, 400, { body: {}, csrf: false });
    await change('member', 'request', 'steam', firstSteamId, 409, { sessionId: sessions.guest });
    await change('member', 'request', 'steam', firstSteamId, 400, { memberId: (await profile('guest')).id });
    await change('member', 'request', 'steam', firstSteamId, 400, { isAdmin: true });
    await post('admin', mapping, { steamId: alternate, username: 'Fixture alt' });
    await post('admin', mapping, { username: 'Second contributor', discordId: discordOnly });
    await primary(firstSteamId);
    try {
      const mappings = await get('admin', '/api/Games/get-all-usernames');
      const before = await game();
      const names = await bylines();
      expect(before.ownedBy.steamId).toHaveLength(2);
      expect((await plan()).items.map(item => item.id)).toContain(before.id);
      expect((await voice()).games.map(item => item.appid)).toContain(200);
      await change('admin', 'request', 'discord', firstDiscordId);
      const self = await decision('admin', 'discord');
      expect((await row('admin')).links[0].blocked).toBeFalsy();
      await decide({ ...self, confirmed: false }, 400);
      await decide({ ...self, sessionId: sessions.member }, 409);
      await decide(self);
      expect((await profile('admin')).accounts).toMatchObject({ steamId: null, discordId: firstDiscordId });
      expect((await row('admin')).history[0]).toMatchObject({ action: 'approve', actorId: self.memberId });
      await decide(self, 409);
      // A Discord link also reserves the primary's Steam account and its alternates.
      await change('member', 'request', 'steam', alternate);
      await decide(await decision('member', 'steam'), 409);
      await change('member', 'cancel', 'steam', alternate);
      await change('admin', 'disconnect', 'discord', firstDiscordId, 204, { confirmed: true });

      const candidates = ['member', 'guest'];
      await change('member', 'request', 'steam', secondSteamId);
      expect((await row('member')).links[0].claimMismatch).toBe(true);
      await change('member', 'cancel', 'steam', secondSteamId);
      await Promise.all(candidates.map(role => change(role, 'request', 'steam', alternate)));
      expect((await row('member')).links[0].claimMismatch).toBe(false);
      for (const role of candidates) expect((await profile(role)).accounts).toBeUndefined();
      const approvals = await Promise.all(candidates.map(role => decision(role, 'steam')));
      expect(approvals[0].group).toEqual(['steam:' + firstSteamId, 'steam:' + alternate, 'discord:' + firstDiscordId]);
      await call('admin', 'POST', review, 400, { body: approvals[0], csrf: false });
      await decide({ ...approvals[0], group: [] }, 409);
      const attempts = await Promise.all(approvals.map(body => decide(body, [204, 409])));
      expect(attempts.map(response => response.status()).sort()).toEqual([204, 409]);
      const won = attempts.findIndex(response => response.status() === 204);
      const owner = candidates[won];
      const other = candidates[1 - won];
      expect((await profile(owner)).accounts).toMatchObject({
        steamId: firstSteamId, discordId: null,
        steamAccounts: [{ steamId: firstSteamId }, { steamId: alternate }],
      });
      // A verified alternate adds an editable link to the primary, never an imported copy.
      const preview = await get(owner, '/api/Games/submissions');
      expect(preview).toMatchObject({ linked: true, ownerRevision: expect.any(String) });
      expect((await get(other, '/api/Games/submissions')).linked).toBe(false);
      const confirmed = { AddMe: 'true', ExpectedOwner: preview.ownerRevision };
      for (const game of [{ Name: 'Verified Player Submission', Platform: 'Arcade' }, { AppId: '780106' }]) {
        const submitted = await (await call(owner, 'POST', '/api/Games/submissions', 201, {
          multipart: { ...game, ...confirmed },
        })).json();
        const path = { id: submitted.id };
        const detail = '/api/Games/by-id/{id}';
        try {
          const saved = await get(owner, detail, { path });
          expect(saved).toMatchObject({
            ownerCount: 1, ownedBy: { steamId: [firstSteamId] },
            ownerLinks: [{ steamId: firstSteamId, platform: game.Platform ?? 'Steam' }],
          });
          await call('admin', 'POST', detail + '/details', 204,
            { path, body: { expectedRevision: saved.editRevision, ownerLinks: [] } });
          expect((await get(owner, detail, { path })).ownerCount).toBe(0);
        } finally {
          if (game.AppId) await call('admin', 'DELETE', '/api/Games/{appid}', 204, { path: { appid: 780106 } });
          else await call('admin', 'DELETE', detail, 204, { path });
        }
      }
      expect((await row(other)).links[0].blocked).toContain('Another member');
      expect((await profile(other)).accounts).toBeUndefined();
      await change(other, 'disconnect', 'steam', alternate, 409, { confirmed: true });
      await change(other, 'request', 'discord', firstDiscordId);
      await decide(await decision(other, 'discord'), 409);
      await decide(await decision(other, 'discord', 'reject'));
      await decide(approvals[won], 409);
      await decide(await decision(owner, 'steam', 'revoke'));
      expect((await profile(owner)).accounts).toBeUndefined();
      expect((await get(owner, '/api/Games/submissions')).linked).toBe(false);
      await call(owner, 'POST', '/api/Games/submissions', 409, {
        multipart: { Name: 'Stale Verified Submission', Platform: 'Arcade', ...confirmed },
      });
      expect((await row(owner)).history[0]).toMatchObject({ action: 'revoke', actorLogin: 'fixture-admin' });
      await decide(await decision(other, 'steam'));
      await change(other, 'request', 'discord', firstDiscordId);
      await decide(await decision(other, 'discord'));
      expect((await profile(other)).accounts).toMatchObject({ steamId: firstSteamId, discordId: firstDiscordId });
      await change(other, 'disconnect', 'steam', alternate, 400);
      await change(other, 'disconnect', 'steam', alternate, 204, { confirmed: true });
      expect((await profile(other)).accounts).toMatchObject({ steamId: null, discordId: firstDiscordId });
      await change(other, 'disconnect', 'discord', firstDiscordId, 204, { confirmed: true });
      expect((await profile(other)).accounts).toBeUndefined();

      await change('guest', 'request', 'discord', discordOnly);
      await decide(await decision('guest', 'discord'));
      expect((await profile('guest')).accounts).toMatchObject({ steamId: null, discordId: discordOnly });
      await change('guest', 'disconnect', 'discord', discordOnly, 204, { confirmed: true });
      expect((await get('member', '/api/session')).user.isAdmin).toBe(false);
      expect((await get('guest', '/api/session')).user.isAdmin).toBe(false);
      expect(await get('admin', '/api/Games/get-all-usernames')).toEqual(mappings);
      expect((await game()).ownedBy).toEqual(before.ownedBy);
      expect((await plan()).items.map(item => item.id)).toContain(before.id);
      expect((await voice()).games.map(item => item.appid)).toContain(200);
      expect(await bylines()).toEqual(names);
    } finally {
      for (const role of parties) {
        for (const link of (await profile(role)).connections.links) {
          await change(role, link.verifiedAt ? 'disconnect' : 'cancel', link.provider, link.accountId, 204, { confirmed: true });
        }
      }
      await primary(null);
    }
  });

  test('admin assignments recheck the active Authentik group and never expose raw directory data', async () => {
    const path = '/api/profile/connections';
    const directory = path + '/directory';
    const assign = path + '/assign';
    for (const role of ['anon', 'bot', 'production', 'member']) {
      const status = role === 'member' ? 403 : 401;
      await call(role, 'GET', directory, status);
      await call(role, 'POST', assign, status, { body: {} });
    }
    const response = await call('admin', 'GET', directory, 200);
    expect(response.headers()['cache-control']).toContain('no-store');
    expect(await response.text()).not.toMatch(/opaque-17|@private|fixture-sensitive|fixture-directory-read|"email"|"subject"/);
    const roster = await response.json();
    expect(roster).toMatchObject({ source: 'authentik', warning: null });
    expect(roster.members.map(person => person.login)).toEqual(
      ['fixture-admin', 'fixture-ember', 'fixture-guest', 'fixture-juno', 'fixture-kite', 'fixture-member']);
    const admin = roster.members.find(person => person.isSelf);
    const ember = roster.members.find(person => person.login === 'fixture-ember');
    const mapped = roster.mappings.find(item => item.group[0] === 'steam:' + firstSteamId);
    const { sessionId } = await get('admin', '/api/session');
    const body = ({ memberId, login, revision }) => ({
      sessionId, confirmed: true, source: roster.source,
      assignments: [{ memberId, login, revision, username: mapped.username, group: mapped.group, providers: ['steam'] }],
    });
    const submit = (data, expected) => call('admin', 'POST', assign, expected, { body: data });
    await call('admin', 'POST', assign, 400, { csrf: false, body: body(ember) });
    await submit({ ...body(ember), confirmed: false }, 400);
    await submit({ ...body(ember), sessionId: 'wrong' }, 409);
    await submit(body({ ...ember, revision: ember.revision + 1 }), 409);
    const control = await client(identity);
    try {
      await expect(await control.post('/fixture/ember?active=false')).toBeOK();
      await submit(body(ember), 409);
    } finally {
      await expect(await control.post('/fixture/ember?active=true')).toBeOK();
      await control.dispose();
    }
    expect(await post('admin', assign, body(admin))).toEqual({ assigned: [admin.memberId], conflicts: [] });
    try {
      await submit(body(ember), 409);
      const profile = await get('admin', '/api/profile');
      expect(profile.accounts).toMatchObject({ steamId: firstSteamId, discordId: null });
      expect(profile.connections.lastActions.steam).toBe('assign');
    } finally {
      const { connections } = await get('admin', '/api/profile');
      await call('admin', 'POST', path, 204, { body: { sessionId, revision: connections.revision,
        action: 'disconnect', provider: 'steam', accountId: firstSteamId, confirmed: true } });
    }
  });

  test('two app instances agree on concurrent daily picks, replacements and independent guilds', async () => {
    const guildId = '200000000000000088';
    const other = '200000000000000087';
    const path = '/api/Quotes/daily';
    const ids = new Set();
    async function capture(scope, index) {
      const quote = await post('bot', '/api/Quotes', {
        guildId: scope, messageId: String(9000 + index), quoteText: 'Rotation fixture ' + index,
        submitter: 'Fixture', quotedPersons: ['Morgan'],
      }, 201);
      ids.add(quote.id);
      return quote.id;
    }
    async function concurrentPick() {
      // "production" is the disposable second app sharing the fixture MongoDB.
      const roles = ['bot', 'member', 'production', 'admin', 'production', 'bot', 'member', 'production'];
      const picks = await Promise.all(roles.map(role => get(role, path, { params: { guildId } })));
      expect(new Set(picks.map(q => q.id)).size).toBe(1);
      expect(picks.every(q => q.guildId === guildId)).toBe(true);
      return picks[0].id;
    }
    const remove = async id => {
      await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: { id } });
      ids.delete(id);
    };
    const archive = (id, archived) => call('admin', 'PUT', '/api/Quotes/archive', 200,
      { body: { ids: [id], archived } });
    try {
      await call('bot', 'GET', path, 404, { params: { guildId } });
      const separate = await capture(other, 0);
      const original = [await capture(guildId, 1), await capture(guildId, 2)];
      const first = await concurrentPick();
      expect(original).toContain(first);
      const newcomer = await capture(guildId, 3);
      expect(await concurrentPick()).toBe(first);
      await archive(first, true);
      const second = await concurrentPick();
      expect(second).not.toBe(first);
      await archive(first, false);
      expect(await concurrentPick()).toBe(second);
      await remove(second);
      const third = await concurrentPick();
      expect([first, second, third].sort()).toEqual([...original, newcomer].sort());
      expect((await get('bot', path, { params: { guildId: other } })).id).toBe(separate);
    } finally {
      for (const id of ids) await remove(id);
    }
  });

  test('daily poster rechecks the guild, speaker aliases, archival and deletion before a cache hit', async () => {
    const path = '/api/Quotes/daily/poster';
    const guildId = '200000000000000085';
    const params = { guildId };
    const other = '200000000000000084';
    const ids = [];
    const quote = async (guildId, messageId, person) => {
      const saved = await post('bot', '/api/Quotes', {
        guildId, messageId, quoteText: 'Look up!', quotedPersons: [person], submitter: 'Fixture',
      }, 201);
      ids.push(saved.id);
    };
    async function version() {
      const response = await call('bot', 'GET', '/api/Quotes/daily', 200, { params });
      const token = response.headers()['x-nerdhub-poster'];
      expect(token).toMatch(/^[A-F0-9]{64}$/);
      return { 'X-NerdHub-Poster': token };
    }
    const read = async (headers, status = 200) => {
      const result = await call('bot', 'GET', path, status, { params, headers });
      if (status === 200) {
        expect(result.headers()['content-type']).toBe('image/jpeg');
        expect(result.headers()['cache-control']).toContain('no-store');
        const bytes = await result.body();
        expect(bytes.length).toBeGreaterThan(10_000);
        return bytes;
      }
    };
    const source = 'Poster Test Name';
    const rename = async target => {
      const route = '/api/Quotes/speakers';
      const { revision } = await get('admin', route);
      await call('admin', 'PUT', route, 200, { body: { revision, source, target } });
    };
    const archive = archived => call('admin', 'PUT', '/api/Quotes/archive', 200,
      { body: { ids: [ids[0]], archived } });
    let merged = false;
    try {
      await quote(guildId, '9101', source);
      await quote(other, '9102', 'New Poster Name');
      for (const role of ['anon', 'admin', 'member', 'production']) await call(role, 'GET', path, 401, { params });
      await call('bot', 'GET', path, 400, { params });
      const before = await version();
      const original = await read(before);
      expect((await read(before)).equals(original)).toBe(true);
      await call('bot', 'GET', path, 409, { params: { guildId: other }, headers: before });
      await rename('New Poster Name');
      merged = true;
      await read(before, 409);
      expect((await read(await version())).equals(original)).toBe(false);
      await rename(null);
      merged = false;
      await archive(true);
      await read(before, 404);
      await archive(false);
      expect((await read(before)).equals(original)).toBe(true);
      await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: { id: ids[0] } });
      ids.shift();
      await read(before, 404);
    } finally {
      if (merged) await rename(null);
      for (const id of ids) await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: { id } });
    }
  });

  test('members can read the archive, only admins can change it, and Discord and daily picks exclude it', async () => {
    const guildId = '200000000000000089';
    const first = {
      guildId, messageId: '300000000000000086', quoteText: 'Private text fixture', archived: true,
      channelName: 'archive-channel', submitter: 'Private fixture', quotedPersons: ['Parker', 'Other speaker'],
    };
    const quote = await post('bot', '/api/Quotes', first, 201);
    const params = { guildId };
    const selection = { params: { ...params, person: 'paRker' } };
    const change = async (ids, archived) =>
      (await call('admin', 'PUT', '/api/Quotes/archive', 200, { body: { ids, archived } })).json();
    const ids = [quote.id];
    const body = { ids, archived: true };
    // A capture cannot set its own archive flag.
    expect((await get('bot', '/api/Quotes/daily', { params })).id).toBe(quote.id);
    expect((await get('member', '/api/Quotes/filters')).persons).toContain('Parker');
    expect((await get('bot', '/api/Quotes/filters', { params })).channels).toContain('archive-channel');
    expect((await get('admin', '/api/Quotes/archived/filters', { params })).persons).toEqual([]);
    const second = await post('bot', '/api/Quotes', {
      guildId, messageId: '300000000000000087', quoteText: 'Available', quotedPersons: ['Parker Junior'],
    }, 201);
    try {
      for (const role of ['anon', 'bot']) {
        await call(role, 'GET', '/api/Quotes/library', 401, { params });
        for (const endpoint of ['page', 'library', 'filters']) {
          await call(role, 'GET', '/api/Quotes/archived/' + endpoint, 401, { params });
        }
      }
      for (const [role, status] of [['anon', 401], ['member', 403], ['bot', 401]]) {
        await call(role, 'GET', '/api/Quotes/selection', status, selection);
        await call(role, 'GET', '/api/Quotes/selection/visible', status, { params });
        await call(role, 'PUT', '/api/Quotes/archive', status, { body });
      }
      await call('admin', 'PUT', '/api/Quotes/archive', 400, { body, csrf: false });
      expect(await get('admin', '/api/Quotes/selection', selection)).toEqual(ids);
      expect((await get('member', '/api/Quotes/page', { params: { ...params, persons: 'parker' } })).total).toBe(1);
      const library = '/api/Quotes/library';
      const initial = await call('member', 'GET', library, 200, { params });
      const headers = { 'If-None-Match': initial.headers().etag };
      expect(headers['If-None-Match']).toBeTruthy();
      expect(initial.headers()['cache-control']).toContain('no-store');
      const { items, groups } = await initial.json();
      expect(items).toHaveLength(2);
      expect(items[0]).not.toHaveProperty('discordUserId');
      expect(groups.flatMap(group => group.indexes.map(i => items[i].id)).sort()).toEqual([quote.id, quote.id, second.id].sort());
      await call('member', 'GET', library, 304, { params, headers });
      const filtered = await get('member', library, { params: { ...params, persons: 'parker' } });
      expect(filtered).toMatchObject({
        unfilteredTotal: 2, items: [{ id: quote.id }], groups: [{ label: 'Parker', indexes: [0] }],
      });
      expect(await change(ids, true)).toEqual({ changed: 1 });
      const updated = await call('member', 'GET', library, 200, { params, headers });
      expect(updated.headers().etag).not.toBe(headers['If-None-Match']);
      expect(await updated.json()).toMatchObject({ unfilteredTotal: 1, items: [{ id: second.id }] });
      for (const role of ['member', 'admin']) {
        const archive = await get(role, '/api/Quotes/archived/library', { params });
        expect(archive).toMatchObject({ unfilteredTotal: 1, items: [{ id: quote.id, quoteText: first.quoteText }] });
        expect(archive.items[0]).not.toHaveProperty('discordUserId');
        expect(archive.items[0]).not.toHaveProperty('speakerHistory');
        expect((await get(role, '/api/Quotes/archived/filters', { params })).persons).toContain('Parker');
      }
      const permalink = await get('member', '/api/Quotes/archived/page', { params: { ...params, quote: quote.id } });
      expect(permalink).toMatchObject({ total: 1, items: [{ id: quote.id, quoteText: first.quoteText }] });
      expect(permalink.items[0]).not.toHaveProperty('speakerHistory');
      expect(await change(ids, true)).toEqual({ changed: 0 });
      expect(await get('admin', '/api/Quotes/selection', selection)).toEqual([]);
      expect(await get('admin', '/api/Quotes/selection/visible', { params })).toEqual([second.id]);
      expect(await get('admin', '/api/Quotes/selection/visible', { params: { ...params, archived: true } })).toEqual(ids);
      expect(await get('admin', '/api/Quotes/selection', { params: { ...selection.params, archived: true } })).toEqual(ids);
      for (const role of ['bot', 'member', 'admin']) {
        expect(await get(role, '/api/Quotes/page', { params: { ...params, quote: quote.id, archived: true } }))
          .toMatchObject({ total: 0, unfilteredTotal: 1, items: [] });
        expect((await get(role, '/api/Quotes/daily', { params })).id).toBe(second.id);
        expect((await get(role, '/api/Quotes/random', { params })).id).toBe(second.id);
      }
      expect((await get('bot', '/api/Quotes', { params })).map(q => q.id)).toEqual([second.id]);
      expect((await get('bot', '/api/Quotes/page', { params: { ...params, search: first.quoteText } })).total).toBe(0);
      expect((await get('member', '/api/Quotes/filters')).persons).not.toContain('Parker');
      expect((await get('bot', '/api/Quotes/filters', { params })).channels).not.toContain('archive-channel');
      const retry = await call('bot', 'POST', '/api/Quotes', 200, { body: first });
      expect(await retry.text()).toBe('');
      const archived = await get('admin', '/api/Quotes/archived/page', { params: { ...params, sort: 'quotedPersons' } });
      expect(archived).toMatchObject({ total: 1, unfilteredTotal: 1, items: [{ id: quote.id, quoteText: first.quoteText }] });
      expect(await change([second.id], true)).toEqual({ changed: 1 });
      for (const path of ['daily', 'random']) await call('bot', 'GET', '/api/Quotes/' + path, 404, { params });
      expect(await change([quote.id, second.id], false)).toEqual({ changed: 2 });
      expect((await get('admin', '/api/Quotes/archived/page', { params })).total).toBe(0);
      expect((await get('member', '/api/Quotes/filters')).persons).toContain('Parker');
      expect((await get('member', '/api/Quotes/page', { params })).total).toBe(2);
    } finally {
      for (const id of [quote.id, second.id]) await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: { id } });
    }
  });

  test('selected speaker replacement preserves other speakers, aliases, visibility and unselected quotes', async () => {
    const path = '/api/Quotes/selection/speakers';
    const aliasPath = '/api/Quotes/speakers';
    const guildId = '200000000000000584';
    const ids = [];
    const quotes = [];
    const add = async (quotedPersons, quoteText) => {
      const payload = {
        guildId, messageId: '30000000000000059' + ids.length, submitter: 'Me', quotedPersons, quoteText,
        channelId: '400000000000000584', channelName: 'bulk speaker correction', timestamp: '2024-02-01T00:00:00Z',
      };
      const created = await post('bot', '/api/Quotes', payload, 201);
      ids.push(created.id);
      quotes.push(payload);
      return created.id;
    };
    const read = id => get('admin', '/api/Quotes/{id}/speakers', { path: { id } });
    const archive = (id, archived) => call('admin', 'PUT', '/api/Quotes/archive', 200, { body: { ids: [id], archived } });
    const aliases = () => get('admin', aliasPath);
    const merge = async target => call('admin', 'PUT', aliasPath, 200, {
      body: { source: 'Bulk nickname', target, revision: (await aliases()).revision },
    });
    const edit = { source: 'Me', target: 'Bailey', updateDialogue: true };
    const preview = (selection, overrides = {}) => post('admin', path + '/preview', { selection, ...edit, ...overrides });
    const save = (token, expected) => call('admin', 'PATCH', path, expected, { body: { token, target: 'Ignored' } });
    let merged = false;
    try {
      const shared = await add(['Me', 'Charlie'], 'Me: "Ready, Charlie?"\r\nCharlie: “Yes, Me!”\r\nMe: unquoted');
      const duplicate = await add(['Me', 'Charlie', 'Bailey'], 'Me: “Again”\nCharlie: "Me!"');
      const other = await add(['Charlie', 'Bulk nickname'], 'Charlie: “Me”\nMe: “No matching attribution”');
      const outside = await add(['Me'], 'Me: "Outside the selection"');
      const hidden = await add(['Me'], 'Me: "Archived"');
      await archive(hidden, true);
      const original = await read(shared);
      const body = { ids: [shared, duplicate, other, shared.toUpperCase()], archived: false };
      for (const [method, url, data] of [
        ['POST', path, body], ['POST', path + '/preview', { selection: 'bad', ...edit }],
        ['POST', path + '/page', { token: 'bad', page: 1 }], ['PATCH', path, { token: 'bad' }],
      ]) {
        for (const [actor, status] of [['anon', 401], ['member', 403], ['bot', 401]]) {
          await call(actor, method, url, status, { body: data });
        }
        await call('admin', method, url, 400, { body: data, csrf: false });
      }
      await call('admin', 'POST', path, 400, { body: { ...body, ids: ['invalid'] } });
      await call('admin', 'POST', path, 409, { body: { ...body, ids: [shared, hidden] } });
      const initial = await post('admin', path, body);
      const preMerge = await preview(initial.selection);
      await merge('Me');
      merged = true;
      await save(preMerge.token, 409);
      const selected = await post('admin', path, body);
      expect(selected.selected).toBe(3);
      expect(selected.speakers).toEqual(expect.arrayContaining([
        { name: 'Me', shownAs: 'Me', count: 2 },
        { name: 'Bulk nickname', shownAs: 'Me', count: 1 },
      ]));
      for (const patch of [{ target: 'x\ny' }, { target: 'Me' }, { source: 'me' }]) {
        await call('admin', 'POST', path + '/preview', 400, { body: { selection: selected.selection, ...edit, ...patch } });
      }
      const stale = await preview(selected.selection);
      await archive(duplicate, true);
      await save(stale.token, 409);
      expect(await read(shared)).toMatchObject({ revision: 0, quotedPersons: original.quotedPersons, quoteText: original.quoteText });
      await archive(duplicate, false);
      const { selection } = await post('admin', path, body);
      const plan = await preview(selection);
      const second = await preview(selection);
      expect(plan).toMatchObject({ selected: 3, changed: 2, combined: 1, changedLines: 2, reviewLines: 1 });
      const page = await post('admin', path + '/page', { token: plan.token, page: 1 });
      expect(page.items).toEqual(plan.items);
      const corrected = 'Bailey: "Ready, Charlie?"\r\nCharlie: “Yes, Me!”\r\nMe: unquoted';
      expect(plan.items).toMatchObject([
        { id: shared, after: { quotedPersons: ['Bailey', 'Charlie'], quoteText: corrected, changedLines: [1], reviewLines: [3] } },
        { id: duplicate, after: { quotedPersons: ['Charlie', 'Bailey'], quoteText: 'Bailey: “Again”\nCharlie: "Me!"' } },
      ]);
      const before = await aliases();
      expect(await (await save(plan.token, 200)).json()).toEqual({ changed: 2, conflicts: 0 });
      await save(plan.token, 409);
      await save(second.token, 409);
      expect(await aliases()).toMatchObject({ rules: before.rules, revision: before.revision });
      expect(await read(shared)).toMatchObject({ revision: 1, quotedPersons: ['Bailey', 'Charlie'], quoteText: corrected });
      expect(await read(duplicate)).toMatchObject({ revision: 1, quotedPersons: ['Charlie', 'Bailey'] });
      for (const index of [2, 3, 4]) {
        expect(await read(ids[index])).toMatchObject({
          revision: 0, quotedPersons: quotes[index].quotedPersons, quoteText: quotes[index].quoteText, archived: index === 4,
        });
      }
      expect(await post('bot', '/api/Quotes', quotes[0])).toMatchObject({
        id: shared, submitter: 'Me', quotedPersons: ['Bailey', 'Charlie'], quoteText: corrected,
      });
      const archived = await post('admin', path, { ids: [hidden], archived: true });
      const archivePlan = await preview(archived.selection, { updateDialogue: false });
      expect(await (await save(archivePlan.token, 200)).json()).toEqual({ changed: 1, conflicts: 0 });
      expect(await read(hidden)).toMatchObject({
        revision: 1, archived: true, quotedPersons: ['Bailey'], quoteText: quotes[4].quoteText,
      });
      expect((await get('member', '/api/Quotes/page', { params: { quote: hidden } })).items).toEqual([]);
      expect(await read(outside)).toMatchObject({ revision: 0, quotedPersons: ['Me'] });
    } finally {
      if (merged) await merge(null);
      for (const id of ids) await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: { id } });
    }
  });

  test('a confirmed speaker correction affects one quote and survives reimport and alias undo', async () => {
    const guildId = '200000000000000581';
    const original = {
      guildId, messageId: '300000000000000581', discordUserId: '100000000000000581',
      channelId: '400000000000000581', channelName: 'reassignment', submitter: 'Original logger',
      quotedPersons: ['Fixture Alex', 'Jo'], timestamp: '2024-02-01T00:00:00Z',
      quoteText: 'Fixture Alex: "Ready?"\nJo: "Yes, Fixture Alex!"',
    };
    const speakerPath = '/api/Quotes/{id}/speakers';
    const previewPath = speakerPath + '/preview';
    const aliasPath = '/api/Quotes/speakers';
    const params = { guildId };
    const ids = [];
    const merge = async target => {
      const { revision } = await get('admin', aliasPath);
      await call('admin', 'PUT', aliasPath, 200, { body: { revision, source: 'Fixture Alex', target } });
    };
    let merged = false;
    try {
      const quote = await post('bot', '/api/Quotes', original, 201);
      const path = { id: quote.id };
      ids.push(quote.id);
      const other = await post('bot', '/api/Quotes', {
        ...original, messageId: '300000000000000582', quotedPersons: ['Fixture Alex', 'Fixture Alexander'],
      }, 201);
      ids.push(other.id);
      const before = (await get('member', '/api/Quotes/page', { params })).items;
      await call('admin', 'PUT', '/api/Quotes/archive', 200, { body: { ids: [other.id], archived: true } });
      await merge('Fixture Alexander');
      merged = true;
      const source = await get('admin', speakerPath, { path });
      expect(source).toMatchObject({
        quotedPersons: original.quotedPersons, resolvedPersons: ['Fixture Alexander', 'Jo'], revision: 0,
      });
      expect((await get('bot', '/api/Quotes/daily', { params })).id).toBe(quote.id);
      // Warm the header cache before changing a byline in this scope.
      expect((await get('bot', '/api/Quotes/filters', { params })).persons).toContain('Fixture Alexander');
      const body = {
        revision: source.revision, aliasRevision: source.aliasRevision, updateDialogue: true,
        speakers: [{ sourceIndex: 0, name: ' Sam ' }, { sourceIndex: 1, name: 'Jo' }, { name: 'sam' }],
      };
      for (const [actor, status] of [['anon', 401], ['member', 403], ['bot', 401]]) {
        await call(actor, 'GET', speakerPath, status, { path });
        await call(actor, 'POST', previewPath, status, { path, body });
        await call(actor, 'PATCH', speakerPath, status, { path, body: { revision: 0, token: 'none' } });
      }
      await call('admin', 'POST', previewPath, 400, { path, body: { ...body, speakers: [{ name: 'a\nb' }] } });
      const plan = async () => (await call('admin', 'POST', previewPath, 200, { path, body })).json();
      const first = await plan();
      const stale = await plan();
      const quoteText = 'Sam: "Ready?"\nJo: "Yes, Fixture Alex!"';
      expect(first.after).toMatchObject({ quoteText, quotedPersons: ['Sam', 'Jo'], changedLines: [1], reviewLines: [] });
      expect(await get('admin', speakerPath, { path })).toEqual(source);
      const confirm = { path, body: { revision: 0, token: first.token } };
      await call('admin', 'PATCH', speakerPath, 400, { ...confirm, csrf: false });
      await call('admin', 'PATCH', speakerPath, 200, confirm);
      await call('admin', 'PATCH', speakerPath, 409, { path, body: { revision: 0, token: stale.token } });
      await call('admin', 'POST', previewPath, 409, { path, body });
      await merge(null);
      merged = false;

      const expected = { ...before.find(item => item.id === quote.id), quoteText, quotedPersons: ['Sam', 'Jo'] };
      expect(await post('bot', '/api/Quotes', original)).toEqual(expected);
      expect(await get('admin', speakerPath, { path })).toMatchObject({
        revision: 1, quoteText, quotedPersons: ['Sam', 'Jo'], archived: false,
      });
      for (const name of ['random', 'daily']) {
        expect(await get('bot', '/api/Quotes/' + name, { params })).toEqual(expected);
      }
      const permalink = await get('member', '/api/Quotes/page', { params: { quote: quote.id } });
      expect(permalink.items).toEqual([expected]);
      const grouped = await get('member', '/api/Quotes/page', { params: { ...params, groupBy: 'quotedPersons' } });
      expect(grouped).toMatchObject({ total: 1, groupedTotal: 2 });
      expect(grouped.items.map(item => item.group.label)).toEqual(['Sam', 'Jo']);
      expect((await get('bot', '/api/Quotes/filters', { params })).persons).toEqual(['Jo', 'Sam']);
      expect((await get('member', '/api/Quotes/page', { params: { ...params, persons: 'Fixture Alex' } })).total).toBe(0);
      const archived = await get('admin', '/api/Quotes/archived/page', { params });
      expect(archived.items).toEqual(before.filter(item => item.id === other.id));
      const later = await post('bot', '/api/Quotes', { ...original, messageId: '300000000000000583' }, 201);
      ids.push(later.id);
      expect(later.quotedPersons).toEqual(original.quotedPersons);
    } finally {
      if (merged) await merge(null);
      for (const id of ids) await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: { id } });
    }
  });

  test('speaker merges cover later captures, remember aliases and can be undone without losing originals', async () => {
    const route = '/api/Quotes/speakers';
    const guildId = '200000000000000090';
    const ids = [];
    async function capture(quotedPersons) {
      const row = await post('bot', '/api/Quotes', { guildId, messageId: String(420 + ids.length),
        quotedPersons, submitter: 'Historical byline', quoteText: 'Original wording' }, 201);
      ids.push(row.id);
    }
    await capture(['Alex']);
    await capture(['Alexander', 'Alex']);
    const { revision, speakers } = await get('admin', route);
    expect(speakers).toContainEqual({ name: 'Alex', count: 2 });
    const body = { source: 'Alex', target: 'Alexander', revision };
    const edit = data => call('admin', 'PUT', route, 200, { body: data });
    try {
      for (const [role, status] of [['member', 403], ['bot', 401]]) {
        await call(role, 'GET', route, status);
        await call(role, 'PUT', route, status, { body });
      }
      await call('admin', 'PUT', route, 400, { body, csrf: false });
      await call('admin', 'PUT', route, 400, { body: { ...body, source: 'Missing' } });
      await edit(body);
      await call('admin', 'PUT', route, 409, { body });
      await capture(['Alex']);
      const after = await get('admin', route);
      expect(after.speakers).toContainEqual({ name: 'Alexander', count: 3 });
      expect(after.speakers.some(entry => entry.name === 'Alex')).toBe(false);
      const filters = await get('member', '/api/Quotes/filters', { params: { guildId } });
      expect(filters.persons).toEqual(['Alexander']);
      expect(filters.submitters).toEqual(['Historical byline']);
      for (const persons of ['Alex', 'aLeXander']) {
        const page = await get('member', '/api/Quotes/page', { params: { persons, guildId, groupBy: 'quotedPersons' } });
        expect(page).toMatchObject({ total: 3, groupedTotal: 3 });
        for (const item of page.items) expect(item).toMatchObject({
          quoteText: 'Original wording', quotedPersons: ['Alexander'], group: { label: 'Alexander', total: 3 },
        });
        expect((await get('admin', '/api/Quotes/selection', { params: { guildId, person: persons } })).sort()).toEqual([...ids].sort());
        expect((await get('admin', '/api/Quotes/selection/visible', { params: { guildId, persons } })).sort()).toEqual([...ids].sort());
      }
      expect((await get('bot', '/api/Quotes/page', { params: { guildId, search: 'Alexander' } })).total).toBe(3);
      for (const path of ['daily', 'random'])
        expect((await get('bot', '/api/Quotes/' + path, { params: { guildId } })).quotedPersons).toEqual(['Alexander']);
      await edit({ ...body, target: null, revision: after.revision });
      const restored = await get('member', '/api/Quotes/page', { params: { guildId, groupBy: 'quotedPersons' } });
      expect(restored).toMatchObject({ total: 3, groupedTotal: 4 });
      expect(restored.items.find(q => q.id === ids[1]).quotedPersons).toEqual(['Alexander', 'Alex']);
      expect(restored.items.filter(q => q.group.label === 'Alex')).toHaveLength(3);
    } finally {
      for (const id of ids) await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: { id } });
    }
  });

  test('speaker groups organize conversations without changing search, credits or Discord', async () => {
    const speakers = '/api/Quotes/speakers';
    const groups = speakers + '/groups';
    const remove = groups + '/{id}';
    const guildId = '200000000000000095';
    const ids = [];
    const capture = async quotedPersons => {
      const quote = await post('bot', '/api/Quotes', { guildId, quotedPersons, messageId: String(640 + ids.length),
        quoteText: 'Group fixture ' + ids.length, submitter: 'Group logger', channelName: 'study' }, 201);
      ids.push(quote.id);
    };
    const view = async (params = {}, archived = false) => get('member',
      '/api/Quotes/' + (archived ? 'archived/' : '') + 'library', { params: { guildId, ...params } });
    const directory = () => get('admin', speakers);
    let id;
    try {
      await capture(['Dr. Jones', 'Dr. Smith', 'Taylor']);
      await capture(['Dr. Smith']);
      const { revision } = await directory();
      const body = { name: 'Professors', members: ['Dr. Jones', 'Dr. Smith'], revision };
      for (const [actor, status] of [['member', 403], ['bot', 401], ['anon', 401]]) {
        await call(actor, 'PUT', groups, status, { body });
        await call(actor, 'DELETE', remove, status, { path: { id: ids[0] }, params: { revision } });
      }
      const created = await (await call('admin', 'PUT', groups, 200, { body })).json();
      id = created.id;
      await call('admin', 'PUT', groups, 409, { body });
      await call('admin', 'DELETE', remove, 409, { path: { id }, params: { revision } });
      await capture(['Dr. Jones']);
      expect((await directory()).groups).toContainEqual({ id, name: body.name, members: body.members, count: 3 });
      const all = await view({ sort: 'quoteCount' });
      expect(all.items).toHaveLength(3);
      expect(all.groups.map(g => [g.label, g.indexes.length])).toEqual([['Professors', 3], ['Taylor', 1]]);
      expect(all.items.find(q => q.id === ids[0]).quotedPersons).toEqual(['Dr. Jones', 'Dr. Smith', 'Taylor']);
      const params = { guildId, speakerGroups: id };
      const page = await get('member', '/api/Quotes/page', { params: { ...params, groupBy: 'quotedPersons' } });
      expect(page).toMatchObject({ total: 3, groupedTotal: 3 });
      expect(page.items[0].group).toEqual({ label: body.name, total: 3, speakerGroupId: id });
      expect((await view({ persons: 'Dr. Smith' })).items).toHaveLength(2);
      expect((await view({ search: 'Dr. Jones' })).items).toHaveLength(2);
      expect((await view({ ...params, groupBy: 'channel' })).groups.map(g => g.label)).toEqual(['study']);
      expect((await view({ ...params, groupBy: 'submitter' })).groups.map(g => g.label)).toEqual(['Group logger']);
      expect((await get('admin', '/api/Quotes/selection/visible', { params })).sort()).toEqual([...ids].sort());
      const facets = await get('member', '/api/Quotes/filters', { params: { guildId } });
      expect(facets.speakerGroups).toEqual([{ id, name: body.name }]);
      expect(facets.persons).toEqual(['Dr. Jones', 'Dr. Smith', 'Taylor']);
      expect(await get('bot', '/api/Quotes/filters', { params: { guildId } })).not.toHaveProperty('speakerGroups');
      const botPage = await get('bot', '/api/Quotes/page', { params: { guildId, groupBy: 'quotedPersons' } });
      expect(botPage.groupedTotal).toBe(5);
      await call('bot', 'GET', '/api/Quotes/page', 400, { params });
      await call('admin', 'PUT', groups, 200, { body: { ...body, id, name: 'Faculty', revision: created.revision } });
      await call('admin', 'PUT', '/api/Quotes/archive', 200, { body: { ids, archived: true } });
      expect((await view(params)).items).toHaveLength(0);
      expect(await get('member', '/api/Quotes/filters', { params: { guildId } })).not.toHaveProperty('speakerGroups');
      const archived = await view(params, true);
      expect(archived.groups.map(g => g.label)).toEqual(['Faculty']);
      expect(archived.items).toHaveLength(3);
      await call('admin', 'DELETE', remove, 204, { path: { id }, params: { revision: (await directory()).revision } });
      id = undefined;
      expect((await view(params, true)).items).toHaveLength(0);
      expect((await view({}, true)).groups.map(g => g.label).sort()).toEqual(facets.persons);
    } finally {
      if (id) await call('admin', 'DELETE', remove, 204, { path: { id }, params: { revision: (await directory()).revision } });
      for (const id of ids) await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: { id } });
    }
  });

  test('quote paging, daily selection, capture deduplication, deletion, and channel configuration', async () => {
    expect(await get('admin', '/api/Games/providers')).toEqual({
      igdb: false, steamLibraries: true, itadPrices: false,
    });
    await call('member', 'GET', '/api/Games/providers', 403);
    await call('anon', 'GET', '/api/Quotes/page', 401);
    await call('member', 'GET', '/api/Quotes', 403);
    expect(await get('admin', '/api/Quotes')).toHaveLength(53);
    const guildId = '200000000000000001';
    const other = '200000000000000004';
    await call('bot', 'GET', '/api/Quotes/random', 400);
    await call('bot', 'GET', '/api/Quotes/page', 400, { params: { guildId: 'legacy' } });
    expect((await get('member', '/api/Quotes/page', { params: { guildId: 'legacy' } })).total).toBe(1);
    const foreign = await post('bot', '/api/Quotes', {
      guildId: other, channelName: 'lounge', quoteText: 'Other server', submitter: 'Another server', quotedPersons: ['Other'],
      messageId: '300000000000000060',
    }, 201);
    for (const path of ['daily', 'random']) {
      expect((await get('bot', '/api/Quotes/' + path, { params: { guildId: other } })).id).toBe(foreign.id);
    }
    expect((await get('bot', '/api/Quotes/filters', { params: { guildId: other } })).persons).toEqual(['Other']);
    expect((await get('member', '/api/Quotes/page', { params: { quote: foreign.id } })).total).toBe(1);
    const scoped = await get('member', '/api/Quotes/page', { params: { guildId: other, search: 'no-such-result' } });
    expect(scoped).toMatchObject({ total: 0, unfilteredTotal: 1 });
    expect((await get('member', '/api/Quotes/page', { params: { guildId: other } })).items.map(item => item.id)).toEqual([foreign.id]);
    expect((await get('member', '/api/Quotes/filters')).persons).toContain('Other');
    await call('admin', 'DELETE', '/api/Quotes/{id}', 204, { path: { id: foreign.id } });
    const page = await get('member', '/api/Quotes/page');
    expect(page).toMatchObject({ total: 53, unfilteredTotal: 53, hasMore: true });
    expect(page.items).toHaveLength(48);
    const last = await get('member', '/api/Quotes/page', { params: { page: 2, includeTotal: false } });
    expect(last).toMatchObject({ total: null, hasMore: false });
    expect(last.items).toHaveLength(5);
    const filters = {
      search: 'Seed quote', persons: 'Alice', channels: 'lounge', sort: 'quotedPersons',
      from: '2024-04-03T12:00:00Z', before: '2024-04-03T12:02:00Z',
    };
    const timeFiltered = await get('member', '/api/Quotes/page', { params: filters });
    expect(timeFiltered).toMatchObject({ total: 1, unfilteredTotal: 53 });
    expect(timeFiltered.items.map(item => item.quoteText)).toEqual(['Seed quote 00']);
    expect(await get('admin', '/api/Quotes/selection/visible', { params: filters })).toEqual([timeFiltered.items[0].id]);
    expect(await get('member', '/api/Quotes/filters')).toEqual({
      persons: ['Alice', 'Bob', 'Legacy'], submitters: ['First fixture player', 'Unscoped'], channels: ['general', 'lounge'],
    });
    for (const field of ['search', 'submitters']) {
      const linked = await get('member', '/api/Quotes/page', { params: { [field]: 'First fixture player', groupBy: 'submitter' } });
      expect(linked.total).toBe(52);
      expect(linked.items[0]).toMatchObject({ submitter: 'First fixture player', group: { label: 'First fixture player', total: 52 } });
    }
    const grouped = await get('member', '/api/Quotes/page', { params: { groupBy: 'quotedPersons', guildId } });
    expect(grouped).toMatchObject({ groupedTotal: 52, total: 52, hasMore: true });
    expect(grouped.items.slice(0, 26).every(item => item.group.label === 'Bob' && item.group.total === 26)).toBe(true);
    expect(grouped.items.slice(26).every(item => item.group.label === 'Alice' && item.group.total === 26)).toBe(true);
    const rest = await get('member', '/api/Quotes/page', { params: { groupBy: 'quotedPersons', guildId, page: 2 } });
    expect(rest.items.map(item => item.group.label)).toEqual(Array(4).fill('Alice'));
    expect(new Set([...grouped.items, ...rest.items].map(item => item.id)).size).toBe(52);
    expect((await get('bot', '/api/Quotes/random', { params: { guildId } })).quoteText).toMatch(/^Seed quote/);
    const daily = await get('bot', '/api/Quotes/daily', { params: { guildId } });
    expect((await get('member', '/api/Quotes/daily', { params: { guildId } })).id).toBe(daily.id);
    const combined = await get('member', '/api/Quotes/daily');
    expect((await get('member', '/api/Quotes/daily')).id).toBe(combined.id);

    const quote = { guildId, quoteText: 'Only one copy of this fixture', quotedPersons: ['Fixture author'],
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
    const concurrent = await Promise.all(Array.from({ length: 8 }, () =>
      call('bot', 'POST', '/api/QuoteCategories', [200, 201], { body: config })));
    expect(concurrent.filter(response => response.status() === 201)).toHaveLength(1);
    const initial = await concurrent[0].json();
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
    expect(await get('member', '/api/Games/{appid}', { path: { appid: 200 } })).toMatchObject({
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
    const same = await call('admin', 'POST', '/api/update-jobs', 202, {
      body: { kind: 'libraries', steamIds: [firstSteamId, firstSteamId], appIds: [200, 200] },
    });
    expect((await same.json()).operationId).toBe(syncId);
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
    expect(trace.filter(entry => ['price', 'metadata'].includes(entry.kind)).every(entry => entry.country === 'us')).toBe(true);
  });

  test('job history is restricted and cancellation releases the active key for a retry', async () => {
    await call('member', 'GET', '/api/update-jobs', 403);
    const { operationId } = await post('admin', '/api/update-jobs', { kind: 'metadata', appIds: [200] }, 202);
    const path = { operationId };
    await call('member', 'POST', jobStatus + '/cancel', 403, { path });
    await call('admin', 'POST', jobStatus + '/cancel', 202, { path });
    expect(await finishJob(operationId)).toMatchObject({ phase: 'Cancelled', result: { cancelled: true } });
    const retry = await call('admin', 'POST', jobStatus + '/retry', 202, { path });
    const { operationIds: [again] } = await retry.json();
    expect(again).not.toBe(operationId);
    expect(await finishJob(again)).toMatchObject({ phase: 'Completed' });
    const recent = await get('admin', '/api/update-jobs', { params: { limit: 10 } });
    expect(recent.find(item => item.operationId === again)).toMatchObject({
      retryOf: operationId, attempt: 1, progress: { phase: 'Completed' },
    });
    await call('admin', 'POST', jobStatus + '/retry', 409, { path: { operationId: again } });
    await call('admin', 'POST', jobStatus + '/cancel', 409, { path: { operationId: again } });
  });

  test('library review and manual additions respect permissions and allow retries', async () => {
    const queue = () => post('admin', '/api/update-jobs', { kind: 'libraries', steamIds: ['76561198000000088'] }, 202);
    const { operationId } = await queue();
    const { result } = await finishJob(operationId);
    expect(result.failedToFetchGameDetails.sort()).toEqual([780001, 780002, 780005]);
    expect(result.storeLookupFailures.sort()).toEqual([780001, 780002]);
    const route = jobStatus + '/blacklist';
    const options = { path: { operationId }, body: [780001, 780002, 780001] };
    await call('member', 'POST', route, 403, options);
    await call('admin', 'POST', route, 400, { ...options, csrf: false });
    await call('admin', 'POST', route, 400, { ...options, body: [780001, 200] });
    await call('admin', 'POST', route, 400, { ...options, body: [780001, 780005] });
    expect(await (await call('admin', 'POST', route, 200, options)).json()).toEqual({ added: 2, alreadyListed: 0 });
    expect(await (await call('admin', 'POST', route, 200, options)).json()).toEqual({ added: 0, alreadyListed: 2 });
    const next = await finishJob((await queue()).operationId);
    expect(next.result.skippedDueToBlacklist.sort()).toEqual([780001, 780002]);
    expect(next.result.failedToFetchGameDetails).toEqual([780005]);
    expect(next.result.storeLookupFailures).toEqual([]);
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
    expect(retry.result.failedToFetchGameDetails.sort()).toEqual([780001, 780005]);
    expect(retry.result.storeLookupFailures).toEqual([780001]);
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

  test('competitive brackets lock picks, scope conditional reads and rescore corrections', async () => {
    const route = '/api/brackets';
    const detail = route + '/{id}';
    const guildId = '200000000000000001';
    const input = { name: 'Competitive fixture', size: 4, teams: ['A', 'B', 'C', 'D'], rounds: ['Semis', 'Final'], guildId };
    await call('admin', 'POST', route, 400, { body: { ...input, pickDeadline: '2020-01-01T00:00:00Z' } });
    const bracket = await post('admin', route, { ...input, pickDeadline: new Date(Date.now() + 2400).toISOString() }, 201);
    const path = { id: bracket.id };
    const opened = await call('member', 'GET', detail, 200, { path });
    const headers = { 'If-None-Match': opened.headers().etag };
    expect(headers['If-None-Match']).toBeTruthy();
    const same = await call('member', 'GET', detail, 304, { path, headers });
    expect(await same.text()).toBe('');
    await call('bot', 'GET', detail, 404, { path, headers, params: { guildId: '999999999999999999' } });
    const pick = { match: 1, revision: 0, winner: 'A' };
    await call('member', 'PUT', detail + '/picks', 200, { path, body: pick });
    await call('admin', 'PUT', detail + '/picks', 200, { path, body: { ...pick, winner: 'B' } });
    await call('member', 'GET', detail + '/standings', 409, { path });
    await call('admin', 'PUT', detail + '/winner', 409, { path, body: pick });
    await call('bot', 'PUT', detail + '/winner', 409, { path, body: pick, params: { guildId } });
    await expect.poll(async () => (await call('member', 'GET', detail, [200, 304], { path, headers })).status(),
      { timeout: 5000, intervals: [300] }).toBe(200);
    expect((await get('member', detail, { path })).picksLocked).toBe(true);
    await call('member', 'PUT', detail + '/picks', 409, { path, body: { ...pick, revision: 1, winner: 'B' } });
    const record = (revision, match, winner, confirm = false, status = 200) =>
      call('admin', 'PUT', detail + '/winner', status, { path, body: { revision, match, winner, confirm } });
    await record(0, 1, 'A');
    await record(1, 2, 'C');
    await record(2, 3, 'A');
    const results = () => get('member', detail + '/standings', { path });
    const rows = await results();
    expect(rows).toMatchObject([{ rank: 1, mine: true, points: 1 }, { rank: 2, mine: false, points: 0 }]);
    expect(Object.keys(rows[0]).sort()).toEqual(['mine', 'name', 'picked', 'points', 'rank']);
    await record(3, 1, 'B', false, 409);
    const corrected = await (await record(3, 1, 'B', true)).json();
    expect(corrected.corrections).toMatchObject([{ previous: 'A', winner: 'B', cleared: [{ match: 3, winner: 'A' }] }]);
    expect(await results()).toMatchObject([{ rank: 1, mine: false, points: 1 }, { rank: 2, mine: true, points: 0 }]);
    await call('admin', 'DELETE', detail, 204, { path });
    await call('member', 'GET', detail, 404, { path, headers });
  });

  test('members can submit bracket picks and admins can record results', async () => {
    const route = '/api/brackets';
    const input = { name: 'Fixture tournament', size: 2, teams: ['First', 'Second'], rounds: ['Final'] };
    const linked = await post('admin', route, { ...input, discordEnabled: true }, 201);
    const params = { guildId: '200000000000000001' };
    expect(await get('bot', route + '/{id}', { path: { id: linked.id }, params })).toMatchObject({ discordEnabled: true });
    await call('admin', 'DELETE', route + '/{id}', 204, { path: { id: linked.id } });
    await call('member', 'POST', route, 403, { body: input });
    const bracket = await post('admin', route, input, 201);
    const path = { id: bracket.id };
    await call('bot', 'GET', route + '/{id}', 404, { path, params });
    expect(await get('member', route)).toContainEqual(expect.objectContaining({ id: bracket.id }));
    expect(await get('member', route + '/{id}', { path })).toMatchObject({ revision: 0 });
    const picks = route + '/{id}/picks';
    expect(await get('member', picks, { path })).toMatchObject({ revision: 0 });
    const picked = await call('member', 'PUT', picks, 200, { path, body: { match: 1, revision: 0, winner: 'Second' } });
    expect(await picked.json()).toMatchObject({ revision: 1 });
    const winner = route + '/{id}/winner';
    await call('admin', 'PUT', winner, 200, { path, body: { match: 1, revision: 0, winner: 'First' } });
    expect(await get('member', route)).toContainEqual(expect.objectContaining({ id: bracket.id, champion: 'First' }));
    await call('member', 'DELETE', route + '/{id}', 403, { path });
    await call('bot', 'DELETE', route + '/{id}', 401, { path });
    await call('admin', 'DELETE', route + '/{id}', 400, { path, csrf: false });
    await call('admin', 'DELETE', route + '/{id}', 204, { path });
    await call('member', 'GET', picks, 404, { path });
    await call('admin', 'DELETE', route + '/{id}', 404, { path });
    expect(await get('member', route)).not.toContainEqual(expect.objectContaining({ id: bracket.id }));

    const session = await get('production', '/api/session');
    actors.production.token = session.csrfToken;
    const template = await post('production', route, { ...input, teams: [] }, 201);
    await call('production', 'DELETE', route + '/{id}', 204, { path: { id: template.id } });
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
    const editionPath = { id: game.id };
    const editor = '/api/Games/by-id/{id}/editor';
    await call('anon', 'GET', editor, 401, { path: editionPath });
    await call('member', 'GET', editor, 403, { path: editionPath });
    expect(await get('admin', editor, { path: editionPath })).toMatchObject({
      rootId: game.id, edition: { id: game.id }, manualFields: expect.any(Array), defaults: expect.any(Object),
      steamGridDbEnabled: false,
    });
    const storeSuggestions = '/api/Games/by-id/{id}/store-suggestions';
    await call('anon', 'GET', storeSuggestions, 401, { path: editionPath });
    await call('member', 'GET', storeSuggestions, 403, { path: editionPath });
    await call('admin', 'GET', storeSuggestions, 503, { path: editionPath });
    const grid = '/api/Games/by-id/{id}/steamgriddb';
    for (const suffix of ['', '/search', '/preview']) {
      await call('anon', 'GET', grid + suffix, 401, { path: editionPath });
      await call('member', 'GET', grid + suffix, 403, { path: editionPath });
      await call('admin', 'GET', grid + suffix, suffix === '/preview' ? 404 : 503, { path: editionPath });
    }
    const metadata = '/api/Games/metadata';
    await call('member', 'GET', metadata + '/unlinked', 403);
    expect(await get('admin', metadata + '/unlinked')).toMatchObject({ items: expect.any(Array), igdbEnabled: false });
    await call('anon', 'GET', metadata + '/artwork', 401);
    await call('member', 'GET', metadata + '/artwork', 403);
    await call('admin', 'GET', metadata + '/artwork', 503);
    await call('admin', 'GET', metadata + '/igdb', 503, { params: { title: 'Fixture game' } });
    await call('admin', 'POST', metadata + '/by-id/{id}/igdb-preview', 503, {
      path: { id: game.id }, body: { igdbId: 42, expectedRevision: game.editRevision, expectedRootId: game.id },
    });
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

  test('members suggest modes and share anonymous shortlists while only admins publish', async () => {
    const game = await get('member', '/api/Games/{appid}', { path: { appid: 200 } });
    const suggestion = '/api/party/suggestions';
    const review = '/api/party/review';
    await call('member', 'GET', review, 403);
    await call('anon', 'POST', suggestion, 401, { body: { gameId: game.id, summary: 'test' } });
    const send = summary => call('member', 'POST', suggestion, 204, { body: { gameId: game.id, summary, broken: true } });
    await send('Try LAN');
    const read = async () => (await get('admin', review)).items.find(item => item.id === game.id).reports;
    const [first] = await read();
    expect(first).toMatchObject({ summary: 'Try LAN', broken: true });
    await send('Try wired LAN');
    const [current] = await read();
    expect(current.ticket).not.toBe(first.ticket);
    await call('admin', 'DELETE', suggestion + '/{id}', 409, { path: { id: first.ticket } });
    await call('admin', 'DELETE', suggestion + '/{id}', 204, { path: { id: current.ticket } });
    await call('member', 'POST', '/api/Games/by-id/{id}/party-play', 403, {
      path: { id: game.id }, body: { expectedRevision: game.editRevision, partyPlay: null },
    });
    const plan = { players: [firstSteamId, secondSteamId], size: 2, systems: ['Windows', 'Linux'] };
    const matches = await post('member', '/api/party/plan', plan);
    expect(matches.items.some(item => item.id === game.id)).toBe(true);
    expect(JSON.stringify(matches)).not.toContain(firstSteamId);
    expect(JSON.stringify(matches)).not.toContain(firstDiscordId);
    expect((await post('member', '/api/party/plan', { ...plan, systems: ['Mac'] })).total).toBe(0);
    const route = '/api/party/shortlists';
    await call('member', 'POST', route, 409, { body: { plan, games: ['arbitrary'] } });
    const saved = await post('member', route, { plan, games: [game.id] });
    expect(await get('member', route)).toEqual(saved);
    const list = await get('bot', route);
    expect(list.items[0]).toMatchObject({ name: game.name, gameId: game.id });
    expect(JSON.stringify(list)).not.toMatch(/fixture player|SteamId|DiscordId/i);
    expect(list).toEqual(saved);
  });

  test('library reviews preserve ownership and flag only complete responses', async () => {
    const root = '/api/library-reviews';
    const id = 'Steam-' + firstSteamId;
    const list = async () => (await get('admin', root)).find(item => item.id === id);
    const read = async () => get('admin', root + '/{id}', { path: { id } });
    const run = async appIds => {
      const job = await post('admin', '/api/update-jobs', { kind: 'libraries', steamIds: [firstSteamId], appIds }, 202);
      expect((await finishJob(job.operationId)).phase).toBe('Completed');
    };
    await call('member', 'GET', root, 403);
    await call('admin', 'POST', '/api/Games/playnite', 200, { multipart: {
      steamId: firstSteamId, file: { name: 'review.csv', mimeType: 'text/csv',
        buffer: Buffer.from('Name,Sources,Game Id\nScenic Test 919002,Steam,919002\n') },
    } });
    const path = { appid: 919002 };
    try {
      const sources = await get('admin', root);
      expect(sources.find(item => item.id === 'Playnite-' + firstSteamId)).toMatchObject({
        status: 'Imported', added: 1, missing: 0, lastComplete: null,
      });
      await run([200]);
      expect((await list()).status).toBe('Filtered');
      expect((await read()).items.some(game => game.appid === 919002)).toBe(false);
      await run([]);
      const review = await read();
      const target = review.items.find(game => game.appid === 919002);
      expect(target).toBeTruthy();
      expect((await list()).lastComplete).toBeTruthy();
      const keep = { path: { id }, body: { gameId: target.id, revision: review.revision } };
      await call('admin', 'POST', root + '/{id}/keep', 204, keep);
      await call('admin', 'POST', root + '/{id}/keep', 409, keep);
      expect((await read()).items.some(game => game.id === target.id)).toBe(false);
      expect((await get('member', '/api/Games/{appid}', { path })).ownedBy.steamId).toContain(firstSteamId);
    } finally { await call('admin', 'DELETE', '/api/Games/{appid}', 204, { path }); }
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
