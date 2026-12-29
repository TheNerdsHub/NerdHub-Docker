// Only available on the isolated --igdb network. Grid dimensions and MIME
// are deliberately absent so the server must inspect the actual image.
const cdn = 'https://cdn2.steamgriddb.com/grid/';
function image(id, name) {
  return { id, author: { name }, tags: [], url: cdn + String(id).padStart(32, '0') + '.png' };
}

export function serveSteamGridDB(request, response, url, json, png) {
  if (request.method !== 'GET') return json(response, {}, 405);
  if (url.hostname === 'cdn2.steamgriddb.com') {
    if (request.headers.authorization || request.headers.cookie) return json(response, {}, 403);
    const id = Number(url.pathname.match(/^\/(?:grid|hero)\/(\d{32})\.png$/)?.[1]);
    if (id === 4) return response.writeHead(302, { Location: image(1).url }).end();
    const size = ({ 1: [920, 430], 2: [600, 900], 3: [64, 64], 9: [1920, 620] })[id];
    if (!size) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
    return response.end(png(...size, Buffer.from(id === 1 ? '8647a5' : '1843a2', 'hex')));
  }
  if (request.headers.authorization !== 'Bearer fixture-grid-key' || url.href.includes('fixture-grid-key')) {
    return json(response, {}, 403);
  }
  const data = rows => json(response, { success: true, data: rows });
  const term = '/api/v2/search/autocomplete/';
  if (url.pathname.startsWith(term)) {
    const title = decodeURIComponent(url.pathname.slice(term.length));
    if (title === 'Missing') return json(response, { success: false }, 404);
    if (title === 'Limit') return json(response, { error: 'fixture-grid-key' }, 429);
    if (title === 'Offline') return json(response, { error: 'fixture-grid-key' }, 503);
    if (title === 'PEAK') return data([{ id: 5492144, name: 'PEAK', verified: true }]);
    return data(title === 'Art sample 18' ? [
      { id: 839, name: 'Art sample 18', verified: true, release_date: 1704067200 },
      { id: 840, name: 'Art sample 18 (Classic)', verified: false },
    ] : []);
  }
  const p = url.searchParams;
  if (['/api/v2/heroes/game/5492144', '/api/v2/heroes/steam/780120'].includes(url.pathname)) {
    if (p.get('dimensions') !== '1920x620,3840x1240,1600x650' || p.get('types') !== 'static' ||
        !['nsfw', 'humor', 'epilepsy'].every(key => p.get(key) === 'false')) return json(response, {}, 400);
    const hero = image(9, 'Peak Artist');
    return data([{ ...hero, url: hero.url.replace('/grid/', '/hero/'), width: 1920, height: 620, type: 'hero' }]);
  }
  if (url.pathname === '/api/v2/grids/steam/780120') return data([image(1, 'Grid Artist')]);
  if (url.pathname === '/api/v2/grids/game/5492144') return data([{ ...image(6, 'Filtered'), tags: ['humor'] }]);
  if (url.pathname === '/api/v2/grids/game/840') {
    if (p.get('dimensions') !== '660x930,600x900,342x482') return json(response, { success: false }, 404);
    if (!p.has('page') || p.get('limit') !== '50') return json(response, {}, 400);
    const page = Number(p.get('page'));
    const pages = [[{ ...image(8, 'Filtered'), tags: ['humor'] }], [image(2, 'First artist')],
      [{ ...image(2, 'Second artist'), id: 7 }]];
    return json(response, { success: true, data: pages[page] ?? [], page, total: pages.length, limit: 1 });
  }
  if (!['/api/v2/grids/game/839', '/api/v2/grids/steam/761006'].includes(url.pathname)) return json(response, {}, 404);
  if (p.get('types') !== 'static' || !['nsfw', 'humor', 'epilepsy'].every(key => p.get(key) === 'false') ||
      p.get('mimes') !== 'image/jpeg,image/png,image/webp') return json(response, {}, 400);
  if (p.get('dimensions') === '660x930,600x900,342x482') return data([image(2, 'Blue Moon')]);
  if (p.get('dimensions') !== '920x430,460x215') return json(response, {}, 400);
  return data([image(1, 'Purple Sun'), image(3, 'Wrong dimensions'), image(4, 'Redirect'),
    { ...image(5, 'Wrong host'), url: 'https://fixtures/avatar/first.png' },
    { ...image(6, 'Tagged'), tags: ['nsfw'] }]);
}
