import { expect, test } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { app, coverPng, firstSteamId, identity, restrictNetwork, signIn } from './support.mjs';

test.skip(!process.env.E2E_IGDB, 'Run separately with ./tests/e2e/run.sh --igdb');
const metadata = '/api/Games/metadata';
const artwork = metadata + '/artwork';
const item = id => '/api/Games/by-id/' + id;
const link = id => metadata + '/by-id/' + id + '/igdb';
const editionId = index => '671ad000000000000000' + String(index).padStart(4, '0');
const cdn = 'https://images.igdb.com/igdb/image/upload/';
const urls = ['https://images.igdb.com', 'https://shared.fastly.steamstatic.com'];
const select = (igdbId, imageId) => ({ action: 'select', igdbId, imageId });
test.beforeEach(async ({ context }) => restrictNetwork(context, urls));

async function admin(page) {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const call = async (path, status = 200, data) => {
    const response = data ? await page.request.post(path, { headers, data }) : await page.request.get(path);
    expect(response.status(), path + ' ' + (await response.text()).slice(0, 400)).toBe(status);
    if (status === 200) return response.json();
  };
  const draft = id => call(item(id) + '/editor');
  const edit = (id, revision, fields, status = 204) =>
    call(item(id) + '/details', status, { expectedRevision: revision, expectedRootId: id, ...fields });
  const preview = (id, revision, igdbId, status = 200) =>
    call(link(id) + '-preview', status, { igdbId, expectedRevision: revision, expectedRootId: id });
  return { call, draft, edit, headers, preview };
}

async function checkOfflineReport(page, batch) {
  const file = '/review/igdb-sample.json';
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ ...batch, fixture: true });
  await page.goto('about:blank');
  const requests = [];
  page.on('request', request => { if (/^https?:/.test(request.url())) requests.push(request.url()); });
  await page.setContent(await readFile('/review/artwork-preview.html', 'utf8'));
  await page.setInputFiles('#files', file);
  await expect(page.locator('#summary')).toContainText(/20 selected of 20.*artwork 5.*screenshot 5.*cover 5.*No usable art 5/);
  await expect(page.locator('#load')).toBeHidden();
  await expect(page.locator('.shape')).toHaveCount(5);
  const download = page.getByRole('button', { name: 'Download proposed changes' });
  const report = async () => {
    const ready = page.waitForEvent('download');
    await download.click();
    const saved = await ready;
    expect(saved.suggestedFilename()).toBe('nerdhub-artwork-review.json');
    return JSON.parse(await readFile(await saved.path(), 'utf8'));
  };
  const all = await report();
  expect(all).toMatchObject({ reviewOnly: true, selected: 20 });
  expect(all.changes.map(item => item.igdbId)).toEqual(batch.items.filter(row => row.status === 'replace').map(row => row.igdbId));
  expect(all.changes.filter(item => item.previousImageId)).toHaveLength(5);
  expect(all.changes.every(item => item.fixture)).toBe(true);
  expect(JSON.stringify(all)).not.toContain('https://');
  await page.getByRole('button', { name: 'Clear sample' }).click();
  await expect(download).toBeDisabled();
  await page.getByLabel('Include Art sample 01').check();
  expect(await report()).toMatchObject({ selected: 1, changes: [{ previousImageId: 'co970000', proposedImageId: 'ar970000' }] });
  expect(requests).toEqual([]);
}

test('a linked 20-title dry run ranks landscapes, protects uploads and Steam, and has no side effects', async ({ page }) => {
  const { call, draft } = await admin(page);
  const before = await draft(editionId(0));
  const response = await page.request.get(artwork);
  await expect(response).toBeOK();
  expect(response.headers()['cache-control']).toContain('no-store');
  const batch = await response.json();
  const rows = batch.items;
  expect(rows).toHaveLength(20);
  expect(rows.map(row => row.id)).toEqual(rows.map((_, i) => editionId(i)));
  expect(rows.map(row => row.igdbId)).toEqual(rows.map((_, i) => 970000 + i));
  expect(rows.filter(row => row.platformName === 'PC')).toHaveLength(10);
  expect(new Set(rows.map(row => row.platformName))).toEqual(new Set(['PC', 'Xbox', 'Nintendo Switch']));
  const best = rows.map(row => row.candidates.find(art => art.suitable)?.source ??
    row.candidates.find(art => art.source === 'IGDB cover')?.source ?? 'none');
  for (const category of ['IGDB artwork', 'IGDB screenshot', 'IGDB cover', 'none']) {
    expect(best.filter(label => label === category)).toHaveLength(5);
  }
  expect(rows.slice(0, 12).map(row => row.status)).toEqual([
    'replace', 'replace', 'unchanged', 'missing', 'manual', 'manual',
    'steam', 'unverified', 'unchanged', 'unverified', 'replace', 'missing',
  ]);
  expect(rows.filter(row => row.status === 'replace').map(row => row.igdbId))
    .toEqual([970000, 970001, 970010, 970012, 970013, 970016, 970017]);
  for (const row of rows.filter(row => ['manual', 'steam', 'unverified', 'missing'].includes(row.status))) {
    expect(row.proposed).toBeFalsy();
  }
  expect(rows[0].proposed).toMatchObject({
    source: 'IGDB artwork', imageId: 'ar970000', width: 920, height: 430, suitable: true,
    url: cdn + 't_720p/ar970000.jpg',
  });
  expect(rows[1].proposed.imageId).toBe('sc970001');
  expect(rows[10].proposed.imageId).toBe('co970010');
  const candidates = rows[0].candidates;
  expect(candidates.filter(candidate => candidate.suitable).map(candidate => candidate.imageId))
    .toEqual(['ar970000', 'alt970000', 'sc970000']);
  expect(candidates.some(art => art.imageId.startsWith('anim') || art.imageId.startsWith('logo'))).toBe(false);
  expect(batch.next).toBe(editionId(19));
  const last = await call(artwork + '?after=' + batch.next);
  expect(last.items.map(row => row.igdbId)).toEqual([970020]);
  expect(last.next).toBeFalsy();
  await call(artwork + '?after=bad', 400);
  await call(artwork + '?after=' + batch.next + '&id=' + rows[0].id, 400);
  expect((await call(artwork + '?id=' + rows[0].id)).items).toEqual([rows[0]]);
  const chosen = ids => artwork + '?' + new URLSearchParams(ids.map(id => ['id', id]));
  const sample = await call(chosen([rows[17].id, rows[0].id, rows[10].id]));
  expect(sample.items).toEqual([rows[0], rows[10], rows[17]]);
  expect(sample.next).toBeFalsy();
  expect((await call(chosen(rows.map(row => row.id)))).items).toEqual(rows);
  await call(chosen([rows[0].id, rows[0].id.toUpperCase()]), 400);
  await call(chosen([rows[0].id, editionId(99)]), 409);
  await call(chosen([...rows.map(row => row.id), editionId(20)]), 400);
  expect(await call(artwork)).toEqual(batch);
  expect(await draft(rows[0].id)).toEqual(before);
  const observations = await call(identity + '/observations');
  const query = observations.find(entry => entry.kind === 'igdb-games' && entry.ids.length === 20);
  expect(query.ids).toEqual(rows.map(row => row.igdbId));
  expect(query.fields).toEqual(expect.arrayContaining(['cover.image_id', 'artworks.image_type.name',
    'artworks.width', 'artworks.height', 'artworks.animated', 'screenshots.image_id', 'screenshots.width',
    'screenshots.height', 'screenshots.animated']));
  expect(observations.filter(entry => entry.kind === 'igdb-token')).toHaveLength(1);
  // The offline comparison sheet uses local shapes for fixture IDs, never public image URLs.
  await writeFile('/artifacts/igdb-sample.json', JSON.stringify({ ...batch, fixture: true }, null, 2));

  const images = [rows[6].headerImage, ...candidates.filter(art => art.suitable).map(art => art.url), rows[2].headerImage];
  const measured = await page.evaluate(async sources => Promise.all(sources.map(async source => {
    const image = new Image();
    image.src = source;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  })), images);
  expect(measured).toEqual([[460, 215], [920, 430], [1200, 600], [1280, 720], [249, 374]]);
  await checkOfflineReport(page, batch);
});

test('a preview binds the edition and revision, keeps overrides through a relink, and restores each slot independently', async ({ page }) => {
  const { call, draft, edit, preview } = await admin(page);
  const id = editionId(0);
  const source = 970000;
  const target = 970100;
  const old = await draft(id);
  expect(old.igdbEnabled).toBe(true);
  const revision = old.edition.editRevision;
  expect((await call(metadata + '/igdb?title=Polaris')).map(game => game.id)).toEqual([target, 970101]);
  expect(await call(metadata + '/igdb?id=' + target)).toMatchObject([{ id: target, name: 'Polaris',
    cover: cdn + 't_cover_small/co970100.jpg', year: 2024 }]);
  await preview(editionId(6), 0, target, 409);
  await preview(id, revision, 999999, 404);
  const stale = await preview(id, revision, target);
  expect(stale).toMatchObject({ previousId: source, name: 'Polaris', currentName: 'Art sample 01',
    header: { imageId: 'ar970100' }, portrait: { imageId: 'co970100' }, developers: ['Observatory'], publishers: ['Orbit'] });
  expect(await draft(id)).toEqual(old);
  await call(link(id), 409, { igdbId: target });
  await edit(id, revision, { header: select(target, 'ar970100') }, 400);
  await edit(id, revision, { header: select(source, 'missing') }, 400);
  await edit(id, revision, { portrait: select(source, 'ar970000') }, 400);
  expect(await draft(id)).toEqual(old);

  const overrides = {
    name: 'Local star maps', shortDescription: '', developers: ['Local studio'],
    header: select(source, 'alt970000'), portrait: select(source, 'co970000'),
  };
  await edit(id, revision, overrides);
  const edited = await draft(id);
  expect(edited.edition).toMatchObject({ headerImage: cdn + 't_720p/alt970000.jpg', portraitImage: cdn + 't_cover_big/co970000.jpg' });
  expect(edited.headerArt).toMatchObject({ imageId: 'alt970000', source: 'IGDB artwork', width: 1200, height: 600 });
  expect(edited.portraitArt).toMatchObject({ imageId: 'co970000', source: 'IGDB cover' });
  expect((await call(artwork + '?id=' + id)).items[0].status).toBe('manual');
  await call(link(id), 409, { igdbId: target, previewToken: stale.previewToken });
  await preview(id, revision, target, 409);
  const plan = await preview(id, edited.edition.editRevision, target);
  expect(plan.manualFields).toEqual(expect.arrayContaining(['headerImage', 'portraitImage', 'developers', 'shortDescription', 'name']));
  const confirm = { igdbId: target, previewToken: plan.previewToken };
  await call(link(editionId(1)), 409, confirm);
  await call(link(id), 409, { ...confirm, igdbId: 970101 });
  await call(link(id), 204, confirm);
  await call(link(id), 409, confirm);

  const linked = await draft(id);
  expect(linked.edition).toMatchObject({ igdbId: target, name: overrides.name, shortDescription: null,
    developers: overrides.developers, publishers: ['Orbit'], headerImage: edited.edition.headerImage,
    portraitImage: edited.edition.portraitImage });
  expect(linked.defaults).toMatchObject({ name: 'Polaris', shortDescription: 'Polaris summary.', developers: ['Observatory'],
    headerImage: plan.header.url, portraitImage: plan.portrait.url });
  expect(linked.headerArt).toEqual(edited.headerArt);
  await edit(id, linked.edition.editRevision, { restoreFields: ['headerImage', 'name'] });
  const restored = await draft(id);
  expect(restored.edition).toMatchObject({ name: 'Polaris', headerImage: plan.header.url, portraitImage: edited.edition.portraitImage });
  expect(restored.headerArt.imageId).toBe(plan.header.imageId);
  expect(restored.portraitArt).toEqual(edited.portraitArt);
  const again = await call(artwork + '?id=' + id);
  expect(again.items[0].status).toBe('unchanged');
  expect(await call(artwork + '?id=' + id)).toEqual(again);
  expect(await draft(id)).toEqual(restored);
  await edit(id, restored.edition.editRevision, { restoreFields: ['portraitImage'] });
  expect((await draft(id)).portraitArt.imageId).toBe(plan.portrait.imageId);
  expect((await call(item(id))).portraitImage).toBe(plan.portrait.url);
});

test('a legacy binary header without override flags survives relinking until an explicit restore', async ({ page }) => {
  const { call, draft, edit, preview } = await admin(page);
  const id = editionId(4);
  const original = await draft(id);
  expect(original.manualFields).toContain('headerImage');
  expect(original.edition.headerImage).toBe(item(id) + '/cover');
  const url = original.edition.headerImage;
  const originalBytes = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
  const bytes = async () => (await page.request.get(original.edition.headerImage)).body();
  expect(await bytes()).toEqual(originalBytes);
  expect((await call(item(id))).headerImage).toBe(url);
  expect((await call(artwork + '?id=' + id)).items[0]).toMatchObject({ headerImage: url, status: 'manual' });
  expect((await call('/api/game-lookup?name=Art%20sample%2005')).game.headerImage).toBe(url);
  await page.goto('/games?q=Art+sample+05');
  const card = page.locator('main a[href="/games/' + id + '"] img');
  await expect(card).toHaveAttribute('src', url);
  await card.evaluate(image => image.decode());
  await card.click();
  const header = page.locator('.detail-hero > img');
  await expect(header).toHaveAttribute('src', url);
  await header.evaluate(image => image.decode());
  const target = 970100;
  const plan = await preview(id, original.edition.editRevision, target);
  expect(plan.manualFields).toContain('headerImage');
  await call(link(id), 204, { igdbId: target, previewToken: plan.previewToken });
  const linked = await draft(id);
  expect(linked.edition.headerImage).toBe(original.edition.headerImage);
  expect((await call(item(id))).headerImage).toBe(url);
  expect(await bytes()).toEqual(originalBytes);
  expect(linked.defaults.headerImage).toBe(plan.header.url);
  await edit(id, linked.edition.editRevision, { restoreFields: ['headerImage'] });
  const restored = await draft(id);
  expect(restored.edition.headerImage).toBe(plan.header.url);
  expect((await call(item(id))).headerImage).toBe(plan.header.url);
  expect(restored.manualFields).not.toContain('headerImage');
  expect((await page.request.get(original.edition.headerImage)).status()).toBe(404);
});

test('a failed artwork request, provider preview or combined edit preserves the previous edition', async ({ page }) => {
  const { call, draft, edit, preview } = await admin(page);
  const id = editionId(20);
  const before = await draft(id);
  expect(before.edition.headerImage).toBe(cdn + 't_cover_big/co970020.jpg');
  await call(artwork + '?id=' + id, 502);
  await preview(id, before.edition.editRevision, 970020, 502);
  await edit(id, before.edition.editRevision, { name: 'Do not save', header: select(970020, 'ar970020') }, 502);
  expect(await draft(id)).toEqual(before);
});

test('an admin compares artwork, restores each slot and reviews an exact IGDB relink in the editor', async ({ page, browserName }) => {
  const { draft } = await admin(page);
  const id = editionId(12);
  const game = 'Art sample 13';
  const original = cdn + 't_cover_big/co970012.jpg';
  const chosen = cdn + 't_720p/alt970012.jpg';
  const panel = page.getByRole('region', { name: 'Edit Game Details' });
  const hero = page.locator('.detail-hero > img');
  const portrait = page.locator('img.portrait-cover');
  const library = await page.context().newPage();
  await library.goto('/games?search=' + encodeURIComponent(game));
  const card = library.locator('.game-card').filter({ hasText: game }).locator('img.card-art');
  await expect(card).toHaveAttribute('src', original);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/games/' + id);
  await expect(hero).toHaveAttribute('src', original);
  await expect(hero).toHaveCSS('object-fit', 'contain');

  async function open(label) {
    await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
    await panel.getByText(label, { exact: true }).click();
  }
  async function snap(locator, name) {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await expect(page.getByRole('link', { name: 'Skip to Content' })).not.toBeInViewport();
    await locator.evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
    await page.screenshot({ path: '/artifacts/' + browserName + '-' + name + '.png', animations: 'disabled' });
  }
  async function save() {
    await panel.getByRole('button', { name: 'Save Changes' }).click();
    await expect(panel).toBeHidden();
  }
  await open('Artwork');
  await panel.getByRole('button', { name: 'Find Artwork for IGDB 970012' }).click();
  const search = panel.getByRole('searchbox', { name: 'Search Artwork' });
  const options = panel.locator('.alternatives .slot');
  await expect(options).toHaveCount(6);
  await search.fill('IGDB screenshot');
  await expect(options).toHaveCount(1);
  await expect(options).toContainText('sc970012');
  await search.fill('IGDB artwork');
  await expect(options).toHaveCount(4);
  await options.filter({ hasText: 'alt970012' }).getByRole('button', { name: 'Use as Header' }).click();
  await search.fill('IGDB cover');
  await expect(options).toHaveCount(1);
  await options.getByRole('button', { name: 'Use as Portrait' }).click();
  await expect(panel.getByAltText('Header preview', { exact: true })).toHaveAttribute('src', chosen);
  await expect(panel.getByAltText('Header preview', { exact: true })).toHaveCSS('object-fit', 'cover');
  await expect(panel.getByAltText('Portrait preview', { exact: true })).toHaveAttribute('src', original);
  await expect(panel.getByAltText('Portrait preview', { exact: true })).toHaveCSS('object-fit', 'contain');
  await expect(panel.locator('.slots')).toContainText('1200 × 600');
  await expect(panel.locator('.slots')).toContainText('249 × 374');
  await search.clear();
  await expect(panel.getByAltText('IGDB screenshot sc970012')).toHaveCSS('object-fit', 'cover');
  await expect(panel.getByAltText('IGDB artwork narrow970012')).toHaveCSS('object-fit', 'contain');
  await snap(panel.locator('details[open]').filter({ has: page.getByText('Artwork', { exact: true }) }), 'artwork-desktop');
  await snap(panel.locator('.alternatives'), 'alternatives-desktop');
  await page.setViewportSize({ width: 375, height: 812 });
  await snap(panel.locator('.slots'), 'artwork-phone');
  await snap(panel.locator('.slots .slot').last(), 'portrait-phone');
  await save();
  await expect(hero).toHaveAttribute('src', chosen);
  await expect(hero).toHaveCSS('object-fit', 'cover');
  await expect(portrait).toHaveAttribute('src', original);
  await expect(portrait).toHaveCSS('object-fit', 'contain');
  await expect(card).toHaveAttribute('src', chosen);
  await expect(card).toHaveCSS('object-fit', 'cover');
  await library.close();
  await snap(page.locator('.detail-hero'), 'saved-phone');

  await open('Artwork');
  await panel.getByRole('button', { name: 'Restore Header' }).click();
  await save();
  await expect(hero).toHaveAttribute('src', original);
  await expect(hero).toHaveCSS('object-fit', 'contain');
  await expect(portrait).toHaveAttribute('src', original);
  await open('Artwork');
  await panel.getByRole('button', { name: 'Restore Portrait' }).click();
  await save();
  await expect(portrait).toHaveCount(0);
  const before = await draft(id);
  expect(before.manualFields).not.toContain('headerImage');
  expect(before.manualFields).not.toContain('portraitImage');

  await open('Provider Match');
  await panel.getByLabel('IGDB Title or ID').fill('970100');
  await panel.getByRole('button', { name: 'Find Matches' }).click();
  await panel.getByRole('button', { name: 'Preview Polaris' }).click();
  const review = panel.getByRole('region', { name: 'Review IGDB Match' });
  await expect(review).toContainText('Polaris · IGDB 970100');
  await expect(review).toContainText('Current edition · Art sample 13 · IGDB 970012');
  await expect(review.getByAltText('Proposed provider header')).toHaveAttribute('src', cdn + 't_720p/ar970100.jpg');
  await expect(review.getByAltText('Proposed provider header')).toHaveCSS('object-fit', 'cover');
  await expect(review.getByAltText('Proposed provider portrait')).toHaveAttribute('src', cdn + 't_cover_big/co970100.jpg');
  await expect(review.getByAltText('Proposed provider portrait')).toHaveCSS('object-fit', 'contain');
  await snap(review, 'igdb-review-phone');
  expect(await draft(id)).toEqual(before);
  await review.getByRole('button', { name: 'Confirm IGDB Match' }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Polaris', exact: true })).toBeVisible();
  await expect(hero).toHaveAttribute('src', cdn + 't_720p/ar970100.jpg');
  await expect(portrait).toHaveAttribute('src', cdn + 't_cover_big/co970100.jpg');
  expect((await draft(id)).edition.igdbId).toBe(970100);
});

test('an admin can inspect a related store page and add just that link without relinking the edition', async ({ page }) => {
  const { call, draft } = await admin(page);
  const id = editionId(14);
  const before = await draft(id);
  const path = item(id) + '/store-suggestions?expectedRevision=';
  await call(path + (before.edition.editRevision + 1), 409);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/games/' + id);
  await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Edit Game Details' });
  await editor.getByText('Store Links', { exact: true }).click();
  const review = editor.getByRole('region', { name: 'Find Missing Links' });
  const title = review.getByRole('searchbox');
  await title.fill('Linked title 970014');
  await title.press('Enter');
  await expect(review.getByRole('button', { name: /to draft/ })).toHaveCount(3);
  for (const reason of ['Related edition', 'Related port', 'Title match only']) await expect(review).toContainText(reason);
  await expect(review).not.toContainText('971304');
  await expect(review).not.toContainText('971305');
  await expect(review.getByRole('link', { name: 'Search Steam' })).toHaveAttribute('href', /search.*Linked%20title%20970014/);
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  const url = 'https://www.nintendo.com/us/store/products/northern-crossing-switch/';
  await expect(review.getByRole('link', { name: /^Nintendo/ })).toHaveAttribute('href', url);
  await review.getByRole('button', { name: 'Add Nintendo to draft for Northern Crossing' }).click();
  await expect(editor.getByLabel('Product Link 1')).toHaveValue(url);
  await expect(review.getByRole('button', { name: /to draft/ })).toHaveCount(2);
  expect(await draft(id)).toEqual(before);
  await editor.getByRole('button', { name: 'Save Changes' }).click();
  await expect(editor).toBeHidden();
  const saved = (await draft(id)).edition;
  expect(saved.igdbId).toBe(970014);
  expect(saved.storefronts).toMatchObject([{ storeId: 'nintendo', source: 'Manual', url }]);
  const next = await call(path + saved.editRevision);
  expect(next.candidates.map(row => row.igdbId)).toEqual([971302, 971303]);
  expect(next.searches.some(row => row.storeId === 'nintendo')).toBe(false);
});

test('an IGDB outage leaves manual uploads available in the editor', async ({ page }) => {
  const { draft } = await admin(page);
  const id = editionId(20);
  await page.goto('/games/' + id);
  await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Edit Game Details' });
  await panel.getByText('Artwork', { exact: true }).click();
  await panel.getByRole('button', { name: 'Find Artwork for IGDB 970020' }).click();
  await expect(panel.getByRole('alert')).toContainText('You can still upload an image.');
  await expect(panel.getByAltText('Header preview', { exact: true })).toHaveAttribute('src', cdn + 't_cover_big/co970020.jpg');
  await panel.getByLabel('Upload Header').setInputFiles(coverPng);
  await expect(panel.getByAltText('Header preview', { exact: true })).toHaveAttribute('src', /^data:image\/png/);
  await panel.getByRole('button', { name: 'Save Changes' }).click();
  await expect(panel).toBeHidden();
  const saved = await draft(id);
  expect(saved.headerArt).toMatchObject({ source: 'Upload', width: 2, height: 2 });
  await expect(page.locator('.detail-hero > img')).toHaveAttribute('src', saved.edition.headerImage);
});

test('linking Steam metadata to an IGDB edition preserves its original GOG copy and upload', async ({ page }) => {
  const { call, draft, edit, headers } = await admin(page);
  const name = 'Polar Freight Classic';
  const created = await page.request.post('/api/Games/manual', { headers, multipart: {
    Name: name, Platform: 'GOG', Cover: coverPng, 'Owners[0].SteamId': firstSteamId, 'Owners[0].PlaytimeMinutes': '90',
  } });
  await expect(created).toBeOK();
  const { id, headerImage } = await created.json();
  const igdbId = 970101, appId = 780105;
  let cleanup = item(id);
  try {
    await call(link(id), 204, { igdbId });
    const before = (await draft(id)).edition;
    expect(before.ownerPlatforms[firstSteamId]).toEqual(['GOG']);
    await call(metadata + '/by-id/' + id + '/steam', 204, { appId });
    cleanup = '/api/Games/' + appId;
    const linked = await draft(id);
    expect(linked.edition).toMatchObject({ id, appid: appId, igdbId, name, headerImage, totalPlaytimeMinutes: 90,
      ownerPlatforms: { [firstSteamId]: ['GOG'] } });
    expect(linked.defaults.name).toBe('Aurora Editor Deluxe');
    await expect(await page.request.get(headerImage)).toBeOK();
    await edit(id, before.editRevision, { name: 'Stale draft' }, 409);
  } finally {
    expect((await page.request.delete(cleanup, { headers })).status()).toBe(204);
  }
});

test('SteamGridDB previews require review, reject redirects and bind to this edition and slot', async ({ page }) => {
  const { call, draft, edit } = await admin(page);
  const id = editionId(6);
  const path = item(id) + '/steamgriddb';
  const original = await draft(id);
  expect(original.steamGridDbEnabled).toBe(true);
  await call(path + '?slot=other', 400);
  await call(path + '?slot=header&matchToken=unknown', 400);
  await call(path + '?slot=header&page=-1', 400);
  const { items: rows, hasMore } = await call(path + '?slot=header');
  expect(hasMore).toBe(false);
  expect(rows.map(row => row.author)).toEqual(['Purple Sun', 'Wrong dimensions', 'Redirect']);
  expect(JSON.stringify(rows)).not.toMatch(/https:|fixture-grid-key/);
  const keys = rows.map(row => row.previewToken);
  const image = { action: 'steamgriddb', imageId: keys[0] };
  await edit(id, original.edition.editRevision, { header: image }, 400);
  const preview = key => page.request.get(path + '/preview?key=' + key);
  expect((await preview(keys[1])).status()).toBe(422);
  expect((await preview(keys[2])).status()).toBe(502);
  const response = await preview(keys[0]);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toContain('no-store');
  expect(response.headers()['content-type']).toBe('image/webp');
  await edit(id, original.edition.editRevision, { portrait: image }, 400);
  await edit(id, original.edition.editRevision + 1, { header: image }, 400);
  await edit(editionId(17), 0, { header: image }, 400);
  await call(item(editionId(17)) + '/steamgriddb/preview?key=' + keys[0], 404);
  expect(await draft(id)).toEqual(original);
  await edit(id, original.edition.editRevision, { header: image });
  const saved = await draft(id);
  expect(saved.headerArt).toMatchObject({ source: 'SteamGridDB', author: 'Purple Sun', width: 920, height: 430 });
  expect(saved.edition.headerImage).toContain(item(id) + '/cover?');
  expect(await (await page.request.get(saved.edition.headerImage)).body()).toEqual(await response.body());
  await edit(id, saved.edition.editRevision, { restoreFields: ['headerImage'] });
  expect((await draft(id)).edition.headerImage).toBe(original.edition.headerImage);
  expect((await page.request.get(saved.edition.headerImage)).status()).toBe(404);
});

test('an admin chooses the matching title and previews credited SteamGridDB art on a phone', async ({ page, browserName }) => {
  const { draft } = await admin(page);
  const id = editionId(17);
  const original = await draft(id);
  const remote = [];
  page.on('request', request => {
    if (new URL(request.url()).hostname.endsWith('steamgriddb.com') || request.url().includes('fixture-grid-key')) {
      remote.push(request.url());
    }
  });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/games/' + id);
  await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Edit Game Details' });
  await panel.getByText('Artwork', { exact: true }).click();
  const summary = panel.getByText('Find Artwork on SteamGridDB', { exact: true });
  await summary.click();
  const search = panel.getByRole('searchbox', { name: 'SteamGridDB Title' });
  for (const [term, message] of [['Offline', 'unavailable'], ['Limit', 'rate limiting']]) {
    await search.fill(term);
    await search.press('Enter');
    await expect(panel.getByRole('alert')).toContainText(message);
    await expect(panel).not.toContainText('fixture-grid-key');
    await expect(panel.getByLabel('Upload Header')).toBeEnabled();
  }
  await search.fill('Missing');
  await search.press('Enter');
  await expect(panel).toContainText('No matching games');
  await search.fill('Art sample 18');
  await panel.getByRole('button', { name: 'Search SteamGridDB' }).click();
  const headers = panel.getByRole('button', { name: 'Find Headers' });
  await expect(headers).toHaveCount(2);
  await expect(panel.getByText('Use as Header')).toHaveCount(0);
  await headers.last().click();
  await expect(panel).toContainText('No usable artwork');
  await panel.getByRole('button', { name: 'Find Portraits' }).last().click();
  await expect(panel).toContainText('More results are available');
  await expect(panel).not.toContainText('Filtered');
  const more = panel.getByRole('button', { name: 'Show More Artwork' });
  await more.click();
  await expect(panel.getByRole('link', { name: 'First artist' })).toBeVisible();
  await page.route(/steamgriddb\?.*page=2/, route => route.fulfill({ status: 503 }), { times: 1 });
  await more.click();
  await expect(panel.getByRole('alert')).toBeVisible();
  await expect(panel.getByRole('link', { name: 'First artist' })).toBeVisible();
  await more.click();
  await expect(panel.getByRole('link', { name: 'Second artist' })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Use as Portrait' })).toHaveCount(2);
  await expect(more).toHaveCount(0);
  await headers.first().click();
  await expect(panel.getByText(/Preview unavailable/)).toHaveCount(2);
  const retry = panel.getByRole('button', { name: 'Retry Preview' }).first();
  const retried = page.waitForResponse(r => r.url().includes('steamgriddb/preview?') && r.status() === 422);
  await retry.click();
  await retried;
  await expect(panel.getByRole('button', { name: 'Use as Header' }).first()).toBeEnabled();
  await expect(panel.getByRole('button', { name: 'Use as Header' }).last()).toBeDisabled();
  await panel.getByRole('button', { name: 'Use as Header' }).first().click();
  await panel.getByRole('button', { name: 'Find Portraits' }).first().click();
  await expect(panel.getByText(/600 × 900/)).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await summary.evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await page.screenshot({ path: '/artifacts/' + browserName + '-steamgriddb-phone.png', animations: 'disabled' });
  await panel.getByRole('button', { name: 'Use as Portrait' }).click();
  expect(await draft(id)).toEqual(original);
  await panel.getByRole('button', { name: 'Save Changes' }).click();
  await expect(panel).toBeHidden();
  const saved = await draft(id);
  expect(saved.edition.igdbId).toBe(original.edition.igdbId);
  expect(saved.edition.headerCredit).toMatchObject({ source: 'SteamGridDB', imageId: '1', author: 'Purple Sun' });
  expect(saved.edition.portraitCredit).toMatchObject({ source: 'SteamGridDB', imageId: '2', author: 'Blue Moon' });
  const lookup = await page.request.get('/api/game-lookup', { params: { name: saved.edition.name } });
  await expect(lookup).toBeOK();
  expect((await lookup.json()).game).toMatchObject({
    id, headerImage: saved.edition.headerImage, portraitImage: saved.edition.portraitImage,
    headerCredit: saved.edition.headerCredit, portraitCredit: saved.edition.portraitCredit,
  });
  const { default: getGame } = await import('/bot/dist/commands/games/getGame.js');
  let reply;
  await getGame.execute({
    options: { getInteger: () => null, getString: () => saved.edition.name },
    deferReply: async () => {}, editReply: async value => { reply = value; },
  });
  const embed = reply.embeds[0].toJSON();
  expect(embed.image.url).toBe('https://hub.example.org/community' + saved.edition.headerImage);
  expect(embed.footer.text).toContain('Art by Purple Sun on SteamGridDB');
  expect(embed.footer.text).not.toContain('Blue Moon');
  await page.context().clearCookies();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Edit Game', exact: true })).toHaveCount(0);
  await expect(page.getByText(/Header by Purple Sun/)).toBeVisible();
  await expect(page.getByText(/Portrait by Blue Moon/)).toBeVisible();
  await expect.poll(() => page.locator('.detail-hero > img').evaluate(element => element.naturalWidth)).toBe(920);
  expect(remote).toEqual([]);
});

test('a member adds an IGDB mod once and the parent ID leads admins to its base game', async ({ page, browser, browserName }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'member') };
  const reviewer = await browser.newPage({ baseURL: app, ignoreHTTPSErrors: true });
  await restrictNetwork(reviewer.context(), urls);
  const review = await admin(reviewer);
  const submit = '/api/Games/submissions';
  const suggestions = '/api/Games/merge-suggestions?modsOnly=true';
  let id;
  try {
    await page.setViewportSize({ width: 320, height: 760 });
    await page.goto('/games/add');
    await page.getByLabel('Add From').selectOption('igdb');
    const query = page.getByLabel('Search IGDB by Title');
    await query.fill('Night Crossing');
    await query.press('Enter');
    await page.getByRole('button', { name: /Night Crossing · 970102 .*Mod/ }).click();
    const save = page.getByRole('button', { name: 'Add to Library' });
    await expect(page.getByLabel('Add me as an owner')).toBeChecked();
    const saved = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(submit));
    await save.click();
    const response = await saved;
    expect(response.status(), await response.text()).toBe(201);
    id = (await response.json()).id;
    expect(await (await page.request.get(item(id))).json()).toMatchObject({
      name: 'Night Crossing', igdbId: 970102, ownerCount: 1, manualOwners: [{ name: 'fixture-member' }],
    });
    await page.getByLabel('Add From').selectOption('igdb');
    await page.getByLabel('IGDB ID').fill('970102');
    const matches = page.getByRole('region', { name: 'Did you mean?' });
    await expect(matches).toContainText('Same IGDB ID');
    await expect(matches.getByRole('link', { name: 'Night Crossing' })).toHaveAttribute('href', '/games/' + id);
    await expect(save).toBeDisabled();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await matches.scrollIntoViewIfNeeded();
    await page.screenshot({ path: '/artifacts/' + browserName + '-mod-submission.png', animations: 'disabled' });
    expect((await page.request.post(submit, { headers, multipart: { IgdbId: '970102' } })).status()).toBe(409);
    expect((await page.request.get(suggestions)).status()).toBe(403);
    const result = await review.call(suggestions);
    expect(result.items.find(row => row.source.id === id)).toMatchObject({
      target: { id: editionId(17) },
      mod: { evidence: 'igdb', edition: { id, igdbId: 970102 }, baseEdition: { id: editionId(17), igdbId: 970017 } },
    });
  } finally {
    if (id) await expect(await reviewer.request.delete(item(id), { headers: review.headers })).toBeOK();
    await reviewer.close();
  }
});

test('exact IGDB links, availability jobs, manual corrections and exclusions use the same edition', async ({ page }) => {
  const { call, draft, headers, edit, preview } = await admin(page);
  const run = async (options, button) => {
    const data = { kind: 'availability', ...options };
    const response = button ? (await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/update-jobs'),
      button.click(),
    ]))[0] : await page.request.post('/api/update-jobs', { headers, data });
    if (button) expect(response.request().postDataJSON()).toEqual(data);
    expect(response.status()).toBe(202);
    const { operationId } = await response.json();
    let job;
    await expect.poll(async () => {
      job = await call('/api/update-jobs/' + operationId);
      return job.progress;
    }, { timeout: 25000 }).toBe(100);
    expect(job.phase, JSON.stringify(job.result)).toBe('Completed');
    return job.result;
  };
  const id = editionId(7);
  const match = await preview(id, (await draft(id)).edition.editRevision, 970007);
  const stores = ['Microsoft Store', 'PlayStation', 'Nintendo', 'Google Play', 'App Store'];
  expect(match.stores).toEqual(stores);
  await call(link(id), 204, { igdbId: 970007, previewToken: match.previewToken });
  const detail = await call(item(id));
  expect(detail.availability).toEqual({
    platforms: ['PC', 'Mac', 'PlayStation', 'Nintendo', 'Android', 'iOS'], stores,
  });
  expect(detail.listings.map(row => row.store.name)).toEqual(stores);
  expect(detail.listings.every(row => row.store.source === 'IGDB' && row.store.url.startsWith('https://'))).toBe(true);
  expect(detail.ownerCount).toBe(0);
  expect(detail.partyPlay ?? null).toBeNull();

  // This older edition has a manually corrected seller but no previous discovery.
  const second = editionId(8);
  const url = 'https://apps.microsoft.com/detail/9TEST0000002';
  await edit(second, (await draft(second)).edition.editRevision, {
    storefronts: [{ name: 'Microsoft Store', url }], excludedStoreIds: ['googleplay'],
  });
  const fresh = await run({ gameId: second });
  expect(fresh).toMatchObject({ checked: 1, updated: 1, newStores: 3, unmatched: 0, ambiguous: 0, failed: 0 });
  expect(fresh.changes).toMatchObject([{ gameId: second, added: ['PlayStation', 'Nintendo', 'App Store'] }]);
  const updated = await call(item(second));
  expect(updated.availability.stores).toEqual(stores.filter(name => name !== 'Google Play'));
  expect(updated.listings[0].store).toMatchObject({ name: 'Microsoft Store', source: 'Manual', url });
  expect(updated.providerDefaults).toBeUndefined();
  expect(updated.excludedStoreIds).toBeUndefined();
  expect((await draft(second)).defaults.storefronts).toHaveLength(5);
  // Leave room beside the editor for the floating Back to Top button.
  await page.setViewportSize({ width: 1440, height: 1200 });
  await page.goto('/games/' + second);
  await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Edit Game Details' });
  await editor.getByText('Store Links', { exact: true }).click();
  const links = editor.locator('details').filter({ has: page.getByText('Store Links', { exact: true }) });
  await expect(links.getByRole('button', { name: /^Edit Link for / })).toHaveCount(3);
  await expect(links.getByRole('button', { name: 'Restore Google Play' })).toBeVisible();
  await expect(links.getByRole('button', { name: 'Use IGDB for Microsoft Store' })).toBeVisible();
  await expect(links.getByLabel('Product Link 1')).toHaveValue(url);
  await links.screenshot({ path: '/artifacts/availability-overrides.png', animations: 'disabled' });
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(editor).toBeHidden();
  await page.goto('/admin?section=platforms');
  const registry = page.getByRole('region', { name: 'Platform and storefront availability' });
  const refresh = registry.getByRole('button', { name: 'Refresh Platform & Storefront Availability' });
  const scope = registry.getByLabel('Games to Refresh');
  await scope.selectOption('missing');
  const missing = await run({ missingOnly: true }, refresh);
  expect(missing.checked).toBeGreaterThan(0);
  expect(missing.ambiguous).toBeGreaterThan(0);
  expect(missing.changes.some(row => row.gameId === editionId(9) && row.issue.includes('Steam'))).toBe(true);
  expect((await call(item(editionId(9)))).availability.stores).toEqual([]);
  // Resolve a real conflict from the report. Choosing one product should
  // suppress future warnings for this seller without changing the IGDB ID.
  const conflict = editionId(9);
  const candidate = await preview(conflict, (await draft(conflict)).edition.editRevision, 970009);
  expect(candidate).toMatchObject({ stores: [], ambiguousStores: ['Steam'] });
  await registry.getByText(/^Store Link Report/).click();
  await registry.locator('a[href="/games/' + conflict + '"]').click();
  await expect(page).toHaveURL(new RegExp('/games/' + conflict + '$'));
  await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
  await editor.getByText('Store Links', { exact: true }).click();
  const review = editor.getByRole('region', { name: 'Find Missing Links' });
  await review.getByRole('button', { name: 'Find Missing Links' }).click();
  const choices = review.getByRole('listitem').filter({ hasText: 'Multiple products' });
  await expect(choices).toHaveCount(2);
  await review.screenshot({ path: '/artifacts/availability-review.png', animations: 'disabled' });
  const selectedUrl = 'https://store.steampowered.com/app/3412';
  const choice = choices.filter({ hasText: selectedUrl }).getByRole('button');
  await expect(choice).toHaveAccessibleDescription(selectedUrl);
  await choice.click();
  await expect(choices).toHaveCount(0);
  await expect(editor.getByLabel('Product Link 1')).toHaveValue(selectedUrl);
  await editor.getByRole('button', { name: 'Save Changes' }).click();
  await expect(editor).toBeHidden();
  await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
  await editor.getByText('Store Links', { exact: true }).click();
  const recheck = await run({ gameId: conflict }, editor.getByRole('button', { name: 'Refresh This Edition' }));
  expect(recheck).toMatchObject({ updated: 1, ambiguous: 0, failed: 0 });
  await expect(editor.getByText('Store Links', { exact: true })).toBeFocused();
  await expect(editor.getByLabel('Product Link 1')).toHaveValue(selectedUrl);
  expect((await call(item(conflict))).listings).toMatchObject([
    { store: { source: 'Manual', name: 'Steam', url: selectedUrl } },
  ]);
  await page.goto('/admin?section=platforms');
  await scope.selectOption('all');
  const all = await run({}, refresh);
  expect(all.checked).toBeGreaterThanOrEqual(missing.checked + 2);
  expect(all.newStores).toBe(0);
  await expect(registry).toContainText(all.checked + ' checked · ' + all.updated + ' updated');
  expect((await call(item(second))).listings).toEqual(updated.listings);
  await edit(second, updated.editRevision, { restoreFields: ['storefronts'] });
  const restored = await call(item(second));
  expect(restored.availability).toEqual(detail.availability);
  expect(restored.listings).toEqual(detail.listings);
});

test('the native Steam link stays fixed when an admin edits other stores', async ({ page }) => {
  const { draft } = await admin(page);
  const id = editionId(6);
  await page.goto('/games/' + id);
  await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Edit Game Details' });
  await editor.getByText('Store Links', { exact: true }).click();
  await expect(editor).toContainText('uses Steam App 761006');
  await editor.getByRole('button', { name: 'Add Store Link' }).click();
  const store = editor.getByLabel('Store 1', { exact: true });
  await store.fill('Steam');
  await editor.getByLabel('Product Link 1').fill('https://store.steampowered.com/app/123');
  await expect(store).toHaveJSProperty('validationMessage', 'Choose another store. Steam is already linked.');
  await editor.getByRole('button', { name: 'Save Changes' }).click();
  await expect(editor).toBeVisible();
  await store.fill('GOG');
  await expect(store).toHaveJSProperty('validationMessage', '');
  const url = 'https://www.gog.com/game/fixture';
  await editor.getByLabel('Product Link 1').fill(url);
  await editor.getByRole('button', { name: 'Save Changes' }).click();
  await expect(editor).toBeHidden();
  expect((await draft(id)).edition).toMatchObject({
    appid: 761006, storefronts: [{ storeId: 'gog', source: 'Manual', url }],
  });
});
