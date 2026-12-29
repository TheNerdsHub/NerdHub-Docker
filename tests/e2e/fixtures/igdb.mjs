// All DNS aliases and credentials are local to the opt-in Compose overlay.
export const igdbHosts = new Set(['id.twitch.tv', 'api.igdb.com', 'images.igdb.com', 'shared.fastly.steamstatic.com']);

// The external ID, IGDB game ID and Steam App ID are deliberately distinct.
// Two source records can describe one game (PEAK) or two different games (Alpine).
const steamProducts = [
  [780120, 972120], [201, 972201], [203, 970003], [205, 972205],
  [201, 972202], [206, 972206], [780106, 972106], [780107, 972107], [780120, 972120],
  [780108, 972108],
].map(([appId, game], i) => ({
  id: 810001 + i, uid: String(appId), game, external_game_source: { id: 1, name: 'Steam' },
}));

const supplementalTitles = new Map([
  [972120, 'PEAK (IGDB fixture)'], [972201, 'Fixture Alpine'], [972202, 'Fixture Alpine Deluxe'],
  [972205, 'Fixture Blocklisted'], [972206, 'Fixture Imported'], [972106, 'Member Racer'], [972107, 'Coastal Courier'],
  [972108, 'Fixture Crossing'],
  // Only discoverable by manual title or ID search. No Steam product corroborates it.
  [972302, 'Fixture Free'],
]);

function steamMatches(query, response, json, observations) {
  const match = query.match(/^fields ([\w.,]+); where external_game_source\.name ~ "Steam" & \((uid = "\d+"(?: \| uid = "\d+")*)\); sort id asc; limit 500; offset (\d+);$/);
  const fields = match?.[1].split(',');
  if (!fields || !['id', 'uid', 'game', 'external_game_source.name'].every(field => fields.includes(field)))
    return json(response, { error: 'expected_batched_steam_ids' }, 400);
  const ids = [...match[2].matchAll(/uid = "(\d+)"/g)].map(item => Number(item[1]));
  const offset = Number(match[3]);
  if (ids.length > 100 || new Set(ids).size !== ids.length || ids.some(id => id < 1 || id > 2147483647))
    return json(response, { error: 'expected_distinct_steam_ids' }, 400);
  observations.push({ kind: 'igdb-steam', ids });
  const rows = steamProducts.filter(row => ids.includes(Number(row.uid)));
  return json(response, rows.slice(offset, offset + 500));
}

function game(id) {
  const kind = id % 4;
  const name = supplementalTitles.get(id) ?? (id === 970100 ? 'Polaris' : id === 970101 ? 'Polaris Deluxe' : 'Linked title ' + id);
  const platform = id < 970010 || id >= 970100 ? { id: 6, name: 'PC (Microsoft Windows)' }
    : id < 970015 ? { id: 130, name: 'Nintendo Switch' } : { id: 11, name: 'Xbox' };
  const products = steamProducts.filter(row => row.game === id).map(row => ({
    ...row, platform, url: 'https://store.steampowered.com/app/' + row.uid,
  }));
  const image = (prefix, width, height, other = {}) => ({ image_id: prefix + id, width, height, ...other });
  return {
    id, name, slug: name.toLowerCase().replaceAll(' ', '-'), summary: name + ' summary.',
    first_release_date: 1704067200, game_type: { type: id === 970101 ? 'Edition' : 'Main Game' },
    ...(id === 970102 ? { name: 'Night Crossing', slug: 'night-crossing', game_type: { type: 'Mod' }, parent_game: 970017 } : {}),
    ...(id === 970014 ? { ports: [971301] } : {}),
    platforms: [platform],
    ...(products.length ? { external_games: products } : {}),
    ...(id === 972120 ? {
      // Exercise platform evidence without inventing purchase links for Xbox and Nintendo.
      // All product IDs and URLs in this fixture are synthetic.
      platforms: [platform, { id: 167, name: 'PlayStation 5' },
        { id: 508, name: 'Nintendo Switch 2' }, { id: 169, name: 'Xbox Series X|S' }],
      external_games: [
        ...products,
        { game: id, external_game_source: { name: 'Microsoft' }, uid: '9TEST0000120', platform },
        { game: id, external_game_source: { name: 'Google Play' }, uid: 'org.example.peak' },
      ],
      websites: [
        { url: 'https://store.playstation.com/en-us/concept/10000120' },
        { url: 'https://www.gog.com/game/peak_provider' },
      ],
    } : {}),
    ...(supplementalTitles.has(id) && id !== 972120 ? {
      platforms: [platform, { id: 130, name: 'Nintendo Switch' }],
      websites: [{ url: 'https://www.nintendo.com/us/store/products/fixture-' + id + '-switch/' }],
    } : {}),
    ...(id === 970007 || id === 970008 ? {
      // One explicit platform has no product link. Other sellers provide only a product ID.
      platforms: [platform, { id: 130, name: 'Nintendo Switch' }, { id: 14, name: 'Mac' }],
      external_games: [
        { game: id, external_game_source: { name: 'Microsoft' }, uid: '9TEST0000001', platform },
        { game: id, external_game_source: { name: 'Google Play' }, uid: 'org.example.sunrise' },
        { game: id, external_game_source: { name: 'App Store' }, uid: '123456789' },
        { game: id + 1, external_game_source: { name: 'Steam' }, uid: '999998' },
      ],
      websites: [
        { url: 'https://store.playstation.com/en-us/concept/10001234' },
        { url: 'https://www.nintendo.com/us/store/products/sunrise-switch/' },
        { url: 'https://example.org/wiki/sunrise' },
      ],
    } : {}),
    ...(id === 970009 ? { external_games: ['3411', '3412'].map(uid =>
      ({ game: id, external_game_source: { name: 'Steam' }, uid })) } : {}),
    genres: [{ id: 9, name: 'Puzzle' }],
    involved_companies: [
      { company: { id: 60, name: 'Observatory' }, developer: true },
      { company: { id: 61, name: 'Orbit' }, publisher: true },
    ],
    ...(kind < 3 ? { cover: image('co', 600, 900) } : {}),
    ...(kind === 0 ? { artworks: [
      image('narrow', 1200, 800), image('small', 320, 150), image('alt', 1200, 600),
      image('anim', 920, 430, { animated: true }),
      image('logo', 920, 430, { image_type: { id: 3, name: 'Logo' } }),
      image('ar', 920, 430, { image_type: { id: 1, name: 'Artwork' } }),
    ] } : {}),
    ...(kind < 2 ? { screenshots: [image('sc', 1920, 1080)] } : {}),
  };
}

function imageFixture(response, url, png) {
  const match = url.pathname.match(/^\/igdb\/image\/upload\/t_(720p|cover_big|cover_small)\/(ar|alt|sc|co|small|narrow)(\d+)\.jpg$/);
  let size;
  if (url.hostname === 'shared.fastly.steamstatic.com') {
    if (url.pathname === '/store_item_assets/steam/apps/761006/header.jpg') size = [460, 215, '04527c'];
  } else if (match) {
    size = match[1] === 'cover_small' ? [60, 90, '2c4b94'] : ({
      co: [249, 374, '2c4b94'], ar: [920, 430, '187c69'], alt: [1200, 600, 'c0502d'],
      sc: [1280, 720, '73527d'], small: [320, 150, '965076'], narrow: [1080, 720, '39548c'],
    })[match[2]];
  }
  if (!size) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
  return response.end(png(size[0], size[1], Buffer.from(size[2], 'hex')));
}

export async function serveIgdb(request, response, url, { json, form, observations, png }) {
  if (url.hostname === 'images.igdb.com' || url.hostname === 'shared.fastly.steamstatic.com') {
    return imageFixture(response, url, png);
  }
  if (request.method !== 'POST') return json(response, { error: 'expected_post' }, 405);
  if (url.hostname === 'id.twitch.tv') {
    const input = await form(request);
    if (url.pathname !== '/oauth2/token' || input.get('client_id') !== 'fixture-igdb-id' ||
        input.get('client_secret') !== 'fixture-igdb-secret' || input.get('grant_type') !== 'client_credentials') {
      return json(response, { error: 'unexpected_client' }, 401);
    }
    observations.push({ kind: 'igdb-token' });
    return json(response, { access_token: 'fixture-igdb-token', expires_in: 3600, token_type: 'bearer' });
  }
  if (request.headers['client-id'] !== 'fixture-igdb-id' || request.headers.authorization !== 'Bearer fixture-igdb-token') {
    return json(response, { error: 'expected_app_token' }, 401);
  }
  let query = '';
  for await (const chunk of request) {
    query += chunk;
    if (query.length > 8192) return json(response, { error: 'query_too_long' }, 413);
  }
  if (url.pathname === '/v4/external_games') return steamMatches(query, response, json, observations);
  if (url.pathname === '/v4/multiquery') {
    observations.push({ kind: 'igdb-search' });
    if (query.includes('where version_parent = 970014;') && query.includes('where id = (971301);')) {
      const candidate = (id, name, url, kind, extra = {}) =>
        ({ id, name, websites: [{ url }], game_type: { type: kind }, ...extra });
      const title = 'Linked title 970014';
      return json(response, [
        { name: 'linked', result: [candidate(971301, 'Northern Crossing', 'https://www.nintendo.com/us/store/products/northern-crossing-switch/',
          'Port', { platforms: [{ name: 'Nintendo Switch' }] })] },
        { name: 'editions', result: [candidate(971302, 'Northern Crossing Gold', 'https://www.gog.com/en/game/northern_crossing_gold',
          'Main Game', { version_parent: 970014 })] },
        { name: 'title', result: query.includes('search "' + title + '";') ? [
          candidate(971303, title, 'https://play.google.com/store/apps/details?id=test.north.crossing', 'Main Game'),
          candidate(971304, title, 'https://apps.apple.com/us/app/addon/id999999999', 'DLC Addon'),
          candidate(971305, title + ' II', 'https://store.steampowered.com/app/998877', 'Main Game'),
        ] : [] },
      ]);
    }
    const matches = query.includes('search "Polaris";');
    const search = query.match(/search "([^"]+)";/)?.[1]?.toLowerCase();
    const supplemental = [...supplementalTitles].filter(([, title]) => search && title.toLowerCase().startsWith(search));
    return json(response, [
      { name: 'editions', result: matches ? [game(970101)] : [] },
      { name: 'other', result: query.includes('search "Night Crossing";') ? [game(970102)] : [] },
      { name: 'main', result: matches ? [game(970100)] : supplemental.map(([id]) => game(id)) },
    ]);
  }
  const match = query.match(/^fields ([\w.,]+); where id = (\d+|\(\d+(?:,\d+)*\)); limit (1|20|200);$/);
  if (url.pathname !== '/v4/games' || !match) return json(response, { error: 'unexpected_igdb_query' }, 400);
  const fields = match[1].split(',');
  const ids = match[2].replace(/[()]/g, '').split(',').map(Number);
  if (ids.length > Number(match[3])) return json(response, { error: 'too_many_ids' }, 400);
  observations.push({ kind: 'igdb-games', ids, fields });
  // The last edition is listed in batches but fails on a fresh single-title lookup.
  if (match[2] === '970020') return json(response, { error: 'fixture_unavailable' }, 503);
  const titles = ids.filter(id => (id >= 970000 && id <= 970020) || id === 970100 || id === 970101 || id === 970102 ||
    supplementalTitles.has(id));
  return json(response, titles.reverse().map(id => {
    const data = game(id);
    // The second storefront read moved this product to a different Steam
    // app. A later refresh fixes the listing, without any admin changes.
    if (id === 972108 && fields.includes('external_games.uid') &&
        observations.filter(row => row.kind === 'igdb-games' && row.ids.includes(id) &&
          row.fields.includes('external_games.uid')).length === 2) {
      data.external_games = [{ ...data.external_games[0], uid: '999999', url: 'https://store.steampowered.com/app/999999' }];
      data.platforms = [{ id: 34, name: 'Android' }];
      data.websites = [];
    }
    return Object.fromEntries(Object.entries(data).filter(([key]) =>
      fields.some(field => field === key || field.startsWith(key + '.'))));
  }));
}
