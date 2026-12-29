// All DNS aliases and credentials are local to the opt-in Compose overlay.
export const igdbHosts = new Set(['id.twitch.tv', 'api.igdb.com', 'images.igdb.com', 'shared.fastly.steamstatic.com']);

function game(id) {
  const kind = id % 4;
  const name = id === 970100 ? 'Polaris' : id === 970101 ? 'Polaris Deluxe' : 'Linked title ' + id;
  const platform = id < 970010 || id >= 970100 ? { id: 6, name: 'PC (Microsoft Windows)' }
    : id < 970015 ? { id: 130, name: 'Nintendo Switch' } : { id: 11, name: 'Xbox' };
  const image = (prefix, width, height, other = {}) => ({ image_id: prefix + id, width, height, ...other });
  return {
    id, name, slug: name.toLowerCase().replaceAll(' ', '-'), summary: name + ' summary.',
    first_release_date: 1704067200, game_type: { type: id === 970101 ? 'Edition' : 'Main Game' },
    ...(id === 970102 ? { name: 'Night Crossing', slug: 'night-crossing', game_type: { type: 'Mod' }, parent_game: 970017 } : {}),
    ...(id === 970014 ? { ports: [971301] } : {}),
    platforms: [platform],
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
    return json(response, [
      { name: 'editions', result: matches ? [game(970101)] : [] },
      { name: 'other', result: query.includes('search "Night Crossing";') ? [game(970102)] : [] },
      { name: 'main', result: matches ? [game(970100)] : [] },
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
  const titles = ids.filter(id => (id >= 970000 && id <= 970020) || id === 970100 || id === 970101 || id === 970102);
  return json(response, titles.reverse().map(id => {
    const data = game(id);
    return Object.fromEntries(Object.entries(data).filter(([key]) =>
      fields.some(field => field === key || field.startsWith(key + '.'))));
  }));
}
