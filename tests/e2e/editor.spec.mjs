import { expect, test } from '@playwright/test';
import { botToken, coverPng, firstSteamId, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

const api = '/api/Games';
const upload = { action: 'upload', upload: coverPng.buffer.toString('base64') };
const endpoint = id => api + '/by-id/' + id;

async function editor(page) {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const read = async path => {
    const response = await page.request.get(path);
    await expect(response).toBeOK();
    return response.json();
  };
  const post = async (path, data, status = 204) => {
    const response = await page.request.post(path, { headers, data });
    expect(response.status(), (await response.text()).slice(0, 500)).toBe(status);
    return status === 200 ? response.json() : null;
  };
  const write = (id, data, status) => post(endpoint(id) + '/details', data, status);
  const create = async multipart => {
    const response = await page.request.post(api + '/manual', { headers, multipart });
    await expect(response).toBeOK();
    return response.json();
  };
  const draft = id => read(endpoint(id) + '/editor');
  const remove = async path => expect((await page.request.delete(path, { headers })).status()).toBe(204);
  return { read, post, write, create, draft, remove, headers };
}

test('Steam overrides survive refresh, invalid image replacements are atomic, and defaults restore independently', async ({ page }) => {
  const { create, read, draft, post, write, remove } = await editor(page);
  const app = 780105;
  const { id, editRevision } = await create({ AppId: String(app) });
  try {
    const data = {
      expectedRevision: editRevision, name: 'Aurora Corrected Edition', shortDescription: '', header: upload, portrait: upload,
      detailedDescription: 'An arctic adventure', aboutTheGame: 'Explore', developers: ['Polar', 'polar'], publishers: ['Aurora'],
      releaseDate: { date: '2026-03-29', comingSoon: false }, genres: ['Puzzle'], categories: ['Co-op'], systems: ['linux'],
      pcRequirements: { minimum: '512 MB', recommended: '1 GB' }, linuxRequirements: { minimum: 'Linux 6' },
      macRequirements: { recommended: '8 GB' }, supportedLanguages: 'English', controllerSupport: 'partial',
      website: 'https://example.org/aurora', storefronts: [{ name: 'GOG.com', url: 'https://www.gog.com/game/aurora' }],
    };
    await write(id, data);
    await write(id, data, 409);
    const saved = await draft(id);
    expect(saved.manualFields).toEqual(expect.arrayContaining(['headerImage', 'portraitImage', 'name', 'shortDescription', 'genres']));
    expect(saved.edition).toMatchObject({
      name: data.name, shortDescription: null, developers: ['Polar'], publishers: ['Aurora'], detailedDescription: 'An arctic adventure',
      genres: [{ description: 'Puzzle' }], categories: [{ description: 'Co-op' }], platforms: { windows: false, linux: true },
      releaseDate: data.releaseDate, pcRequirements: data.pcRequirements, macRequirements: { recommended: '8 GB' },
      supportedLanguages: 'English', website: data.website, controllerSupport: 'partial', storefronts: [{ name: 'GOG' }],
    });
    for (const url of [saved.edition.headerImage, saved.edition.portraitImage]) {
      const image = await page.request.get(url);
      expect(image.headers()['content-type']).toBe('image/webp');
      expect((await image.body()).subarray(8, 12).toString()).toBe('WEBP');
    }
    const revision = saved.edition.editRevision;
    for (const invalid of [
      { name: 'Do not save this', header: { action: 'upload', upload: 'dGVzdA==' } },
      { portrait: { action: 'upload', upload: Buffer.alloc(8 * 1024 * 1024 + 1).toString('base64') } },
      { name: 'Conflict', restoreFields: ['name'] }, { restoreFields: ['_id'] },
      { genres: [' '] }, { releaseDate: { date: '2026-02-30' } }, { website: 'javascript:alert(1)' },
      { storefronts: [{ name: 'GOG', url: 'https://user@evil.example' }] }, { appid: 200 }, { systems: ['$unknown'] },
    ]) await write(id, { ...invalid, expectedRevision: revision }, 400);
    expect((await draft(id)).edition).toMatchObject({ editRevision: revision, name: data.name, headerImage: saved.edition.headerImage });
    await post(api + '/update-game-info/' + app, undefined, 200);
    const refreshed = await draft(id);
    expect(refreshed.edition).toEqual(expect.objectContaining({
      name: data.name, shortDescription: null, editRevision: revision, headerImage: saved.edition.headerImage,
      portraitImage: saved.edition.portraitImage, genres: saved.edition.genres, developers: saved.edition.developers,
      categories: saved.edition.categories, platforms: saved.edition.platforms, pcRequirements: saved.edition.pcRequirements,
    }));
    expect(refreshed.defaults).toMatchObject({ name: 'Aurora Editor Deluxe', shortDescription: 'Metadata from the Steam fixture.' });
    const lookup = await page.request.get('/api/game-lookup?appId=' + app, { headers: { Authorization: 'Bearer ' + botToken } });
    expect((await lookup.json()).game).toMatchObject({ name: data.name, headerImage: saved.edition.headerImage });
    expect((await read('/api/catalog?search=Aurora%20Corrected')).items[0]).toMatchObject({ name: data.name, headerImage: saved.edition.headerImage });
    await write(id, { expectedRevision: revision, restoreFields: ['shortDescription'] });
    const partial = await draft(id);
    expect(partial.edition).toMatchObject({ name: data.name, shortDescription: 'Metadata from the Steam fixture.' });
    expect(partial.manualFields).not.toContain('shortDescription');
    expect(partial.manualFields).toContain('name');
    await write(id, { expectedRevision: partial.edition.editRevision, restoreFields: ['name', 'headerImage', 'genres'], portrait: { action: 'remove' } });
    const restored = await read(api + '/' + app);
    expect(restored).toMatchObject({ name: 'Aurora Editor Deluxe', headerImage: refreshed.defaults.headerImage,
      genres: [{ description: 'Action' }], website: data.website });
    expect(restored.portraitImage).toBeFalsy();
    expect(restored).not.toHaveProperty('providerDefaults');
    expect((await page.request.get(saved.edition.headerImage)).status()).toBe(404);
    expect((await page.request.get(saved.edition.portraitImage)).status()).toBe(404);
  } finally {
    await remove(api + '/' + app);
  }
});

test('a Playnite reimport updates the provider default but keeps corrected labels and the game identity', async ({ page }) => {
  const { headers, read, draft, write, remove } = await editor(page);
  const load = async (name, platform) => {
    const file = { name: 'editor.csv', mimeType: 'text/csv', buffer: Buffer.from(
      'Name,Sources,Game Id,Platforms,Time Played\n' + name + ',GOG,editor-reimport,' + platform + ',2880\n') };
    const response = await page.request.post(api + '/playnite', { headers, multipart: { file, steamId: firstSteamId } });
    expect(await response.json()).toMatchObject({ imported: 1 });
  };
  await load('Skyline Wanderer', 'PC (Windows)');
  const { id, editRevision } = (await read('/api/catalog?search=Skyline%20Wanderer')).items[0];
  try {
    await write(id, { expectedRevision: editRevision, name: 'Skyline Official', platformName: '', librarySource: 'Epic' });
    await load('Skyline Wanderer DX', 'Mac');
    const updated = await draft(id);
    expect(updated.edition).toMatchObject({ name: 'Skyline Official', librarySource: 'Epic', totalPlaytimeMinutes: 48 });
    expect(updated.edition.platformName).toBeFalsy();
    expect(updated.defaults).toMatchObject({ name: 'Skyline Wanderer DX', platformName: 'Mac', librarySource: 'GOG' });
    await write(id, { expectedRevision: updated.edition.editRevision, restoreFields: ['platformName', 'librarySource'] });
    expect((await draft(id)).edition).toMatchObject({ name: 'Skyline Official', platformName: 'Mac', librarySource: 'GOG' });
  } finally {
    await remove(endpoint(id));
  }
});

test('editing a merged sibling requires its current root, and undo keeps both editions intact', async ({ page }) => {
  const { post, create, draft, write, read, remove } = await editor(page);
  const left = await create({ Name: 'Aurora Special', Platform: 'Xbox' });
  const right = await create({ Name: 'Aurora Standard', Platform: 'PlayStation' });
  try {
    const pair = { sourceId: left.id, targetId: right.id };
    const preview = await post(api + '/merge-preview', [pair], 200);
    await post(api + '/merge', { ...pair, expectedRevision: preview.revision });
    try {
      const edition = await draft(left.id);
      expect(edition).toMatchObject({ rootId: right.id, edition: { id: left.id, name: left.name } });
      const change = { expectedRevision: edition.edition.editRevision, name: 'Aurora Special Reissue', header: upload };
      await write(left.id, change, 409);
      await write(left.id, { ...change, expectedRootId: right.id });
      expect((await draft(right.id)).edition).toMatchObject({ name: right.name, headerImage: null });
      expect((await draft(left.id)).edition.name).toBe(change.name);
    } finally {
      const history = await read(api + '/merge-history');
      await post(api + '/undo-merge', { expectedRevision: history.revision, revision: history.items[0].revision });
    }
    const restored = await draft(left.id);
    expect(restored).toMatchObject({ rootId: left.id, edition: { name: 'Aurora Special Reissue', headerImage: expect.stringMatching(/cover/) } });
    expect((await draft(right.id)).edition).toMatchObject({ name: right.name, headerImage: null });
    await write(left.id, { expectedRevision: restored.edition.editRevision, name: 'Old root', expectedRootId: right.id }, 409);
  } finally {
    await remove(endpoint(left.id));
    await remove(endpoint(right.id));
  }
});
