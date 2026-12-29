import { deflateSync, crc32 } from 'node:zlib';
import { createServer as createImageServer } from 'node:http';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { igdbHosts, serveIgdb } from './igdb.mjs';
import { serveSteamGridDB } from './steamgriddb.mjs';

const issuer = 'https://fixtures';
const clientId = 'nerdhub-e2e';
const clientSecret = 'fixture-client-secret';
const callback = 'https://app.nerdhub.test:8443/signin-oidc';
const signingKeyId = 'fixture-key';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const key = { ...publicKey.export({ format: 'jwk' }), kid: signingKeyId, use: 'sig', alg: 'RS256' };
const pending = new Map();
const codes = new Map();
const avatarTokens = new Map();
const observations = [];

function json(response, body, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

function html(response, body) {
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(`<!doctype html><html lang="en"><title>NerdHub test identity provider</title>${body}</html>`);
}

function registry(request, response, url) {
  const token = 'fixture-registry-token';
  if (url.pathname === '/token') return json(response, { token });
  if (request.headers.authorization !== 'Bearer ' + token) return json(response, { error: 'token_required' }, 401);
  const match = url.pathname.match(/^\/v2\/thenerdshub\/(nerdhub-app|nerdhub-discord)\/(manifests|blobs)\/(.+)$/);
  if (!match) return json(response, { error: 'unknown_package' }, 404);
  const [, image, kind, reference] = match;
  const version = image === 'nerdhub-app' ? process.env.E2E_APP_VERSION : 'v2024.02.01.000000';
  const imageManifest = 'sha256:' + 'a'.repeat(64);
  const config = 'sha256:' + 'b'.repeat(64);
  if (kind === 'manifests') {
    if (image === 'nerdhub-discord' && reference === 'latest') {
      return json(response, { manifests: [
        { digest: 'sha256:' + 'c'.repeat(64), platform: { os: 'unknown', architecture: 'unknown' } },
        ...['amd64', 'arm64'].map(architecture => ({ digest: imageManifest, platform: { os: 'linux', architecture } })),
      ] });
    }
    if (reference === 'latest' || reference === imageManifest) return json(response, { config: { digest: config } });
  }
  if (kind === 'blobs' && reference === config) return json(response, { config: { Env: ['VERSION=' + version] } });
  return json(response, { error: 'unknown_image_ref' }, 404);
}

function attribute(value) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

async function form(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 8192) throw new Error('Fixture form exceeded its size limit');
  }
  return new URLSearchParams(body);
}

function jwt(claims) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const data = `${encode({ alg: 'RS256', typ: 'JWT', kid: signingKeyId })}.${encode(claims)}`;
  return `${data}.${sign('RSA-SHA256', Buffer.from(data), privateKey).toString('base64url')}`;
}

// The public usernames are intentionally different from these users' subjects.
const directoryIds = { ember: 'opaque-17', juno: 'opaque-42', kite: 'opaque-67' };
const subject = role => Object.hasOwn(directoryIds, role) ? directoryIds[role] : `fixture-${role}`;
let emberActive = true;

function directory(request, response, url) {
  const group = '612d34b4-713b-4944-9d95-e569591c6276';
  const query = url.searchParams;
  if (request.headers.authorization !== 'Bearer fixture-directory-read') return json(response, {}, 403);
  if (query.get('groups_by_pk') !== group || query.get('is_active') !== 'true' ||
      query.getAll('type').sort().join() !== 'external,internal') return json(response, {}, 400);
  const page = Number(query.get('page'));
  if (![1, 2].includes(page)) return json(response, {}, 400);
  const person = (role, name, extra = {}) => ({
    uid: subject(role), username: 'fixture-' + role, name, type: 'internal', is_active: true, groups: [group],
    email: role + '@private.invalid', attributes: { private: 'fixture-sensitive' }, ...extra,
  });
  const pages = [
    [person('admin', 'Admin'), person('member', 'Test Member'), person('guest', 'Test Guest'),
      person('wrong', 'Outside', { groups: [] }), person('worker', 'Robot', { type: 'service_account' })],
    [person('ember', 'Ember Fox', { is_active: emberActive }), person('juno', 'Juno Ray', { type: 'external' }),
      person('kite', 'Kite Owl'), person('inactive', 'Inactive', { is_active: false })],
  ];
  return json(response, { pagination: { current: page, next: page === 1 ? 2 : 0, count: pages.flat().length },
    results: pages[page - 1] });
}

async function oidc(request, response, url) {
  if (url.pathname === '/.well-known/openid-configuration') {
    return json(response, {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      jwks_uri: `${issuer}/jwks.json`,
      response_types_supported: ['code'],
      response_modes_supported: ['query', 'form_post'],
      grant_types_supported: ['authorization_code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['RS256'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      scopes_supported: ['openid', 'profile', 'email', 'goauthentik.io/api'],
    });
  }
  if (url.pathname === '/jwks.json') return json(response, { keys: [key] });

  if (url.pathname === '/authorize' && request.method === 'GET') {
    const query = url.searchParams;
    if (query.get('client_id') !== clientId || query.get('redirect_uri') !== callback ||
        query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256' ||
        !query.get('code_challenge') || !query.get('state') || !query.get('nonce')) {
      return json(response, { error: 'invalid_request' }, 400);
    }
    const id = randomUUID();
    pending.set(id, query);
    return html(response, `<main><h1>Fixture sign-in</h1><form method="post" action="/authorize">
      <input type="hidden" name="id" value="${id}">
      <label>Profile picture<select name="picture">
        <option value="none">None</option>
        <option value="first">First</option>
        <option value="replacement">Replacement</option>
        <option value="broken">Broken</option>
        <option value="inline">Inline file</option>
        <option value="upload-first">First upload</option>
        <option value="upload-replacement">Replacement upload</option>
        <option value="insecure">Insecure URL</option>
      </select></label>
      <button name="account" value="member">Sign in as member</button>
      <button name="account" value="guest">Sign in as guest</button>
      <button name="account" value="admin">Sign in as admin</button>
      <button name="account" value="ember">Sign in as ember</button>
      <button name="account" value="juno">Sign in as juno</button>
      <button name="account" value="kite">Sign in as kite</button>
      <button name="account" value="cancel">Cancel Sign-in</button>
      </form></main>`);
  }

  if (url.pathname === '/authorize' && request.method === 'POST') {
    const input = await form(request);
    const query = pending.get(input.get('id'));
    pending.delete(input.get('id'));
    const account = input.get('account');
    if (!query || !['member', 'admin', 'guest', 'cancel', ...Object.keys(directoryIds)].includes(account))
      return json(response, { error: 'invalid_request' }, 400);
    const code = account === 'cancel' ? null : randomUUID();
    if (code) codes.set(code, { account, query, picture: input.get('picture') });
    const result = code ? 'code' : 'error';
    const value = code ?? 'access_denied';
    const state = query.get('state');
    if (query.get('response_mode') === 'form_post') {
      return html(response, `<form id="authorization" method="post" action="${callback}">
        <input type="hidden" name="${result}" value="${value}">
        <input type="hidden" name="state" value="${attribute(state)}">
        <button type="submit">Return to NerdHub</button>
        </form><script>document.getElementById('authorization').submit()</script>`);
    }
    const destination = new URL(callback);
    destination.searchParams.set(result, value);
    destination.searchParams.set('state', state);
    response.writeHead(302, { Location: destination.toString() });
    return response.end();
  }

  if (url.pathname === '/token' && request.method === 'POST') {
    const input = await form(request);
    const code = input.get('code');
    const entry = codes.get(code);
    codes.delete(code);
    const basic = 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const clientAuthenticated = request.headers.authorization === basic ||
      (input.get('client_id') === clientId && input.get('client_secret') === clientSecret);
    const challenge = createHash('sha256').update(input.get('code_verifier') ?? '').digest('base64url');
    if (!clientAuthenticated || input.get('grant_type') !== 'authorization_code' || !entry ||
        input.get('redirect_uri') !== callback || challenge !== entry.query.get('code_challenge')) {
      return json(response, { error: 'invalid_grant' }, 400);
    }
    const pictures = new Map([
      ['first', issuer + '/avatar/first.png'],
      ['replacement', issuer + '/avatar/replacement.png'],
      ['broken', issuer + '/avatar/broken.png'],
      ['inline', 'data:image/png;base64,' + 'A'.repeat(12_000)],
      ['insecure', 'http://fixtures/avatar/first.png'],
    ]);
    const picture = entry.query.get('scope')?.split(' ').includes('profile') ? pictures.get(entry.picture) : undefined;
    const now = Math.floor(Date.now() / 1000);
    const accessToken = randomUUID();
    if (entry.query.get('scope')?.split(' ').includes('goauthentik.io/api')) {
      avatarTokens.set(accessToken, entry.picture);
    }
    return json(response, {
      token_type: 'Bearer',
      expires_in: 300,
      access_token: accessToken,
      id_token: jwt({
        iss: issuer, aud: clientId, sub: subject(entry.account), iat: now, exp: now + 300,
        ...(entry.account === 'member' ? { steam_id: '76561198000000001' } : {}),
        ...(entry.account === 'ember' ? { steam_id: '76561198000000402' } : {}),
        groups: entry.account === 'admin' ? ['nerdhub-members', 'nerdhub-admins'] : ['nerdhub-members'],
        nonce: entry.query.get('nonce'), preferred_username: `fixture-${entry.account}`,
        picture, given_name: 'Test', family_name: entry.account, email: `${entry.account}@example.test`,
      }),
    });
  }

  return json(response, { error: 'fixture_not_found' }, 404);
}

function steamLibrary(response, url) {
  if (url.searchParams.get('key') === 'fixture-steam-key' && url.pathname.startsWith('/ISteamUserStats/')) {
    if (url.pathname.endsWith('/GetSchemaForGame/v2/')) {
      return json(response, { game: { gameName: 'Fixture', availableGameStats: {
        achievements: [{ name: 'FIRST', displayName: 'First Steps', hidden: 0 }],
      } } });
    }
    if (url.pathname.endsWith('/GetPlayerAchievements/v1/')) {
      const steamId = url.searchParams.get('steamid');
      observations.push({ kind: 'achievements', appid: url.searchParams.get('appid'), steamId });
      return json(response, { playerstats: steamId === '76561198000000001'
        ? { success: true, achievements: [{ apiname: 'FIRST', achieved: 0 }] }
        : { success: false } });
    }
  }
  if (url.pathname.toLowerCase() !== '/iplayerservice/getownedgames/v1/' ||
      url.searchParams.get('key') !== 'fixture-steam-key') {
    return json(response, { error: 'unexpected_library_request' }, 400);
  }
  const raw = url.searchParams.get('input_json') ?? '';
  // Preserve the decimal Steam ID exactly. It exceeds JavaScript's safe integer range.
  const steamId = /"steamid"\s*:\s*(\d+)/.exec(raw)?.[1];
  const input = JSON.parse(raw);
  if (!steamId || input.include_played_free_games !== true) return json(response, { error: 'invalid_input' }, 400);
  const all = {
    '76561198000000001': [200, 206],
    '76561198000000002': [200, 201],
    '76561198000000004': [],
    '76561198000000088': [780001, 780002, 780005],
    '76561198000000089': [780003, 780004, 780005],
  }[steamId];
  const ids = input.appids_filter ?? [];
  observations.push({ kind: 'library', steamId, ids });
  if (!all) return json(response, { response: {} });
  const games = all.filter(id => !ids.length || ids.includes(id)).map(appid => ({ appid, playtime_forever: 125 }));
  return json(response, { response: { game_count: games.length, games } });
}

const igdbSteamGames = process.env.E2E_IGDB ? { 780107: 'Coastal Courier', 780108: 'Fixture Crossing', 780120: 'PEAK' } : {};
const gameNames = {
  200: 'Fixture Alpha', 201: 'Fixture Alpine', 202: 'Fixture Free',
  203: 'Fixture Unpriced', 205: 'Fixture Blocklisted', 206: 'Fixture Imported',
  780101: 'ZZ Pending Metadata First', 780102: 'ZZ Pending Metadata Second',
  550: 'Left 4 Dead 2', 780105: 'Aurora Editor Deluxe', 780106: 'Member Racer',
  ...igdbSteamGames,
};

function steamStore(response, url) {
  if (url.pathname === '/api/storesearch/' && url.searchParams.get('term') === 'Member Race' &&
      url.searchParams.get('cc') === 'us') {
    return json(response, { total: 1, items: [{ id: 780106, name: gameNames[780106], type: 'app' }] });
  }
  if (url.pathname !== '/api/appdetails' || url.searchParams.get('cc') !== 'us')
    return json(response, { error: 'expected_explicit_US_store' }, 400);
  const ids = (url.searchParams.get('appids') ?? '').split(',').map(Number);
  const filter = url.searchParams.get('filters');
  observations.push({ kind: filter ? 'price' : 'metadata', ids, country: url.searchParams.get('cc') });
  if ((!filter && ids.length !== 1) || (filter && filter !== 'price_overview'))
    return json(response, { error: 'unexpected_store_query' }, 400);
  if (!filter && [780104, 780005].includes(ids[0])) return json(response, {});
  return json(response, Object.fromEntries(ids.map(id => {
    if (id === 206 && filter) return [id, { success: false }];
    if (id === 204 && filter && !(process.env.E2E_PRICES && ids.length === 1)) return [id, { success: true, data: { price_overview: {
      currency: 'JPY', initial: 1800, final: 1480, discount_percent: 17, final_formatted: '¥1,480',
    } } }];
    const simulated = process.env.E2E_PRICES && filter && (id === 204 || (id >= 500000 && id < 505000));
    if (!gameNames[id] && !simulated) return [id, { success: false }];
    const priced = id !== 202 && id !== 203;
    const price = {
      currency: 'USD', initial: 2500, final: id === 200 ? 1500 : 1700, discount_percent: id === 200 ? 40 : 32,
      initial_formatted: '$25.00', final_formatted: id === 200 ? '$15.00' : '$17.00',
    };
    if (filter) return [id, { success: true, data: priced ? { price_overview: price } : [] }];
    const data = {
      ...(id === 550 || id === 780105 || id === 780106 || igdbSteamGames[id] ? { type: 'game' } : {}),
      steam_appid: id, name: gameNames[id], header_image: 'https://app.nerdhub.test:8443/TheNerdsStill.png',
      short_description: 'Metadata from the Steam fixture.',
      is_free: id === 202, platforms: { windows: true, linux: id === 200 },
      genres: [{ id: '1', description: id === 201 ? 'Adventure' : 'Action' }],
      categories: [{ id: 1, description: 'Multi-player' }],
      metacritic: { score: id === 200 ? 94 : 65 },
    };
    if (priced) data.price_overview = price;
    if (id === 780105) data.release_date = { date: 'Nov 16, 2004', coming_soon: false };
    if (id === 200) {
      data.short_description = 'A cooperative &quot;hide &amp; seek&quot; game.';
      data.detailed_description = '<p>Fixture campaign overview</p>';
      data.pc_requirements = { minimum: '<b>8 GB RAM</b>' };
      data.linux_requirements = { minimum: '64-bit Linux' };
    }
    return [id, { success: true, data }];
  })));
}

// Keep the price benchmark on the isolated Compose network. The fake store
// accepts the same batch boundaries, region, currency and PC platform as the app.
async function storeDeals(request, response, url) {
  if (request.headers['itad-api-key'] !== 'fixture-store-key') return json(response, {}, 401);
  if (url.pathname === '/service/shops/v1' && url.searchParams.get('country') === 'US') {
    observations.push({ kind: 'shops' });
    return json(response, [{ id: 1, title: 'Steam' }]);
  }
  if (request.method !== 'POST') return json(response, {}, 400);
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const ids = JSON.parse(Buffer.concat(chunks).toString());
  if (!Array.isArray(ids) || !ids.length || ids.length > 200) return json(response, {}, 400);
  if (url.pathname === '/lookup/id/shop/1/v1') {
    observations.push({ kind: 'store-lookup', ids });
    return json(response, Object.fromEntries(ids.map(product =>
      [product, '00000000-0000-4000-8000-' + product.slice(4).padStart(12, '0')])));
  }
  if (url.pathname !== '/games/prices/v3' || url.searchParams.get('country') !== 'US') return json(response, {}, 400);
  observations.push({ kind: 'store-prices', ids });
  return json(response, ids.map(id => ({ id, deals: [{
    shop: { name: 'GOG' }, price: { amountInt: 900, currency: 'USD' },
    regular: { amountInt: 2500, currency: 'USD' }, cut: 64,
    platforms: [{ name: 'Windows' }], url: 'https://www.gog.com/game/fixture',
  }] })));
}

const server = createServer({
  key: readFileSync('/certs/server.key'),
  cert: readFileSync('/certs/server.pem'),
}, async (request, response) => {
  try {
    const url = new URL(request.url, `https://${request.headers.host}`);
    if (process.env.E2E_IGDB && ['www.steamgriddb.com', 'cdn2.steamgriddb.com'].includes(url.hostname)) {
      return serveSteamGridDB(request, response, url, json, png);
    }
    if (process.env.E2E_IGDB && igdbHosts.has(url.hostname)) {
      return await serveIgdb(request, response, url, { json, form, observations, png });
    }
    if (process.env.E2E_PRICES && url.hostname === 'api.isthereanydeal.com') return await storeDeals(request, response, url);
    if (url.hostname === 'api.steampowered.com') return steamLibrary(response, url);
    if (url.hostname === 'store.steampowered.com') return steamStore(response, url);
    if (url.hostname !== 'fixtures') return json(response, { error: 'unknown_fixture_host' }, 404);
    if (url.pathname === '/api/v3/core/users/me/') {
      const token = request.headers.authorization?.replace(/^Bearer /, '');
      if (!avatarTokens.has(token)) return json(response, { error: 'invalid_token' }, 401);
      const picture = avatarTokens.get(token);
      avatarTokens.delete(token);
      const upload = picture === 'upload-first' ? cover : picture === 'upload-replacement' ? tiny : null;
      return json(response, { user: { avatar: upload ? 'data:image/png;base64,' + upload.toString('base64') : null } });
    }
    if (url.pathname === '/api/v3/core/users/') return directory(request, response, url);
    if (url.pathname === '/fixture/ember' && request.method === 'POST') {
      emberActive = url.searchParams.get('active') === 'true';
      return json(response, { emberActive });
    }
    if (url.pathname === '/if/user/') return html(response, '<h1>Fixture user settings</h1>');
    if (url.pathname === '/avatar/first.png' || url.pathname === '/avatar/replacement.png') {
      response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      return response.end(url.pathname === '/avatar/first.png' ? cover : tiny);
    }
    if (url.pathname === '/health') return json(response, { status: 'ok' });
    if (url.pathname === '/observations') return json(response, observations);
    if (url.pathname === '/discord-version') return json(response, { version: 'v2024.01.01.000000' });
    if ((url.pathname === '/token' && url.searchParams.get('service') === 'ghcr.io') || url.pathname.startsWith('/v2/')) {
      return registry(request, response, url);
    }
    return await oidc(request, response, url);
  } catch (error) {
    console.error('Fixture request failed:', error.message);
    json(response, { error: 'fixture_error' }, 500);
  }
});
server.listen(443, '0.0.0.0');

// Generate a 64px square sample. Tiny sources exercise the converter's PNG fallback.
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type), data]);
  const result = Buffer.alloc(body.length + 8);
  result.writeUInt32BE(data.length);
  body.copy(result, 4);
  result.writeUInt32BE(crc32(body), 4 + body.length);
  return result;
}
function png(width, height, color) {
  const header = Buffer.from('00000000000000000802000000', 'hex');
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  const stride = 1 + 3 * width;
  const pixels = Buffer.alloc(stride * height);
  for (let row = 0; row < height; row++) pixels.fill(color, row * stride + 1, (row + 1) * stride);
  if (Buffer.isBuffer(color)) {
    // Draw a frame 4% in from each edge so a cropped title margin is visible in screenshots.
    const x = Math.floor(width * .04), y = Math.floor(height * .04);
    const stroke = Math.max(2, Math.round(height * .012));
    for (let row = y; row < height - y; row++) {
      const start = row * stride + 1 + 3 * x;
      const end = (row + 1) * stride - 3 * x;
      const horizontal = row < y + stroke || row >= height - y - stroke;
      pixels.fill(235, start, horizontal ? end : start + 3 * stroke);
      pixels.fill(235, end - 3 * stroke, end);
    }
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const cover = png(64, 64, 0);
const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVQI12N0a9ryn4GBgYGJAQoAJXoCf5fo1zkAAAAASUVORK5CYII=', 'base64');
createImageServer((request, response) => {
  if (request.url === '/cover.png') {
    response.writeHead(200, { 'Content-Type': 'image/png' });
    return response.end(cover);
  }
  if (request.url !== '/tiny.png') return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': 'image/png' });
  response.end(tiny);
}).listen(8090);
