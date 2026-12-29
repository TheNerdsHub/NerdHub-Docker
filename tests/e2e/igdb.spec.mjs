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
  async function runJob(data, button, path = '/api/update-jobs') {
    const response = button ? (await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/update-jobs'),
      button.click(),
    ]))[0] : await page.request.post(path, { headers, data });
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
  }
  return { call, draft, edit, headers, preview, runJob };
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
  // An existing Steam edition can preview additional platforms without replacing its source.
  const steam = await draft(editionId(6));
  expect(await preview(editionId(6), steam.edition.editRevision, target)).toMatchObject({
    steamAppId: 761006, steamEvidence: 'unverified', previousId: 970006,
  });
  expect(await draft(editionId(6))).toEqual(steam);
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
  expect(edited.headerArt).toMatchObject({ igdbId: source, imageId: 'alt970000', source: 'IGDB artwork', width: 1200, height: 600 });
  expect(edited.portraitArt).toMatchObject({ igdbId: source, imageId: 'co970000', source: 'IGDB cover' });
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
  expect(restored.headerArt).toMatchObject({ igdbId: target, imageId: plan.header.imageId });
  expect(restored.portraitArt).toEqual(edited.portraitArt);
  const again = await call(artwork + '?id=' + id);
  expect(again.items[0].status).toBe('unchanged');
  expect(await call(artwork + '?id=' + id)).toEqual(again);
  expect(await draft(id)).toEqual(restored);
  await edit(id, restored.edition.editRevision, { restoreFields: ['portraitImage'] });
  expect((await draft(id)).portraitArt).toMatchObject({ igdbId: target, imageId: plan.portrait.imageId });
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
  const { call, draft, edit, preview, runJob } = await admin(page);
  const run = (options, button) => runJob({ kind: 'availability', ...options }, button);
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

const steamQueue = metadata + '/unlinked?queue=steam-igdb';
const reviewEdition = id => '/games/' + id + '?review=igdb';
const steamDetail = appId => '/api/Games/' + appId;
const peakAvailability = {
  platforms: ['PC', 'PlayStation', 'Xbox', 'Nintendo'],
  stores: ['Steam', 'GOG', 'Microsoft Store', 'PlayStation'],
};

async function verifyPeak(page, { call, draft }, before) {
  // IGDB deliberately supplies a different title, artwork and genre. Its
  // platform list also contains two consoles without a store product.
  const game = await call(item(before.id));
  expect(game).toMatchObject({
    id: before.id, appid: 780120, igdbId: 972120, name: 'PEAK', ownerCount: 1,
    headerImage: before.headerImage, genres: before.genres, notes: before.notes,
    platforms: before.platforms, shortDescription: before.shortDescription,
    totalPlaytimeMinutes: 120, ownerPlatforms: before.ownerPlatforms,
    playtimeByUser: before.playtimeByUser, priceOverview: before.priceOverview,
    priceObservation: before.priceObservation, availability: peakAvailability,
  });
  expect(game.steamIgdbCandidates).toBeUndefined();
  expect(game.steamIgdbStatus).toBeUndefined();
  const links = game.listings.map(row => row.store);
  expect(links.map(row => row.name)).toEqual(peakAvailability.stores);
  expect(links[0].url).toBe('https://store.steampowered.com/app/780120');
  expect(links[1]).toMatchObject({ source: 'Manual', url: 'https://www.gog.com/game/peak_corrected' });
  const saved = await draft(game.id);
  expect(saved.excludedStoreIds).toEqual(['googleplay']);
  expect(saved.defaults.storefronts.some(row => row.url === 'https://www.gog.com/game/peak_provider')).toBe(true);
  expect(saved.defaults.storefronts.some(row => row.storeId === 'googleplay')).toBe(true);
  const lookup = await call('/api/game-lookup?appId=780120');
  expect(lookup.game.availability).toEqual(peakAvailability);
  expect(lookup.game.igdbId).toBe(972120);
  // The bot can filter on a platform supplied only by IGDB, even without a store product.
  const pick = await call('/api/game-lookup/random?genre=Adventure&platform=Xbox%20Series%20X%7CS');
  expect(pick.game).toMatchObject({ appid: 780120, igdbId: 972120, availability: peakAvailability });
  const catalog = await call('/api/catalog?search=PEAK&availableOn=Xbox&availableFrom=PlayStation');
  expect(catalog.items).toMatchObject([{ name: 'PEAK', availability: peakAvailability }]);

  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/games/' + game.id);
  const hero = page.locator('.detail-hero');
  await expect(hero.getByRole('heading', { name: 'PEAK', exact: true })).toBeVisible();
  await expect(hero).toContainText('$19.99');
  for (const platform of peakAvailability.platforms)
    await expect(hero.getByText(platform, { exact: true })).toBeVisible();
  await expect(hero).toContainText('4 stores');
  await expect(page.locator('#storefronts').getByRole('link')).toHaveCount(4);
  await expect(page.getByText(/Platforms and store links from IGDB/)).toBeVisible();
  await hero.screenshot({ path: '/artifacts/steam-igdb-peak.png', animations: 'disabled' });

  // A normal Edit Game visit starts with Provider Match collapsed. Searching
  // should leave it open, and cancelling the preview must not change the link.
  await hero.getByRole('button', { name: 'Edit Game', exact: true }).click();
  const editor = page.getByRole('region', { name: 'Edit Game Details' });
  await editor.getByText('Provider Match', { exact: true }).click();
  await editor.getByLabel('IGDB Title or ID').fill('PEAK');
  await editor.getByRole('button', { name: 'Find Matches' }).click();
  await editor.getByRole('button', { name: 'Preview PEAK (IGDB fixture)' }).click();
  await expect(editor.getByRole('region', { name: 'Review IGDB Match' })).toContainText('Steam App ID 780120');
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(editor).toBeHidden();
  expect(await draft(game.id)).toEqual(saved);
}

test('Steam backfill links exact editions, keeps native data and sends competing products to admin review', async ({ page }) => {
  const session = await admin(page);
  const { call, runJob, draft, preview } = session;
  const peak = await call(steamDetail(780120));
  const alpine = await call(steamDetail(201));
  const duplicate = await call(steamDetail(203));
  const other = await call(item(editionId(3)));
  expect(peak).toMatchObject({ id: editionId(21), name: 'PEAK', priceOverview: { final: 1999 } });
  expect(peak.igdbId).toBeUndefined();
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto('/admin?section=platforms');
  const panel = page.getByRole('region', { name: 'Steam games on IGDB' });
  const result = await runJob({ kind: 'steam-igdb' }, panel.getByRole('button', { name: 'Match Steam Games to IGDB' }));
  expect(result).toMatchObject({ linked: 1, ambiguous: 1, duplicates: 1, failed: 0 });
  expect(result.changes).toEqual(expect.arrayContaining([
    expect.objectContaining({ gameId: peak.id, status: 'linked', igdbIds: [972120] }),
    expect.objectContaining({ gameId: alpine.id, status: 'ambiguous', igdbIds: [972201, 972202] }),
    expect.objectContaining({ gameId: duplicate.id, status: 'duplicate', igdbIds: [970003] }),
  ]));
  const lookups = (await call(identity + '/observations')).filter(row => row.kind === 'igdb-steam');
  expect(lookups.some(row => row.ids.includes(780120) && row.ids.includes(201))).toBe(true);
  expect(lookups.flatMap(row => row.ids)).not.toContain(205);
  expect(lookups.flatMap(row => row.ids)).not.toContain(761006);
  await panel.getByText(/^Steam to IGDB Report/).click();
  await expect(panel.getByRole('link', { name: alpine.name })).toHaveAttribute('href', reviewEdition(alpine.id));
  await panel.screenshot({ path: '/artifacts/steam-igdb-report.png', animations: 'disabled' });
  await panel.getByRole('link', { name: 'Review Steam Games for IGDB' }).click();
  const table = page.getByRole('table', { name: 'Steam games waiting for IGDB' });
  await expect(table.getByText(/972201, 972202/)).toBeVisible();
  await expect(table.getByText(/970003/)).toBeVisible();
  await expect(table).not.toContainText('PEAK');
  await expect(table).not.toContainText('Fixture Blocklisted');
  await table.screenshot({ path: '/artifacts/steam-igdb-review.png', animations: 'disabled' });
  const choices = (await call(steamQueue)).items;
  expect(choices.find(row => row.id === alpine.id)).toMatchObject({
    steamIgdbStatus: 'ambiguous', steamIgdbCandidates: [972201, 972202],
  });
  expect(choices.find(row => row.id === duplicate.id)).toMatchObject({
    steamIgdbStatus: 'duplicate', steamIgdbCandidates: [970003],
  });
  const warning = await preview(duplicate.id, (await draft(duplicate.id)).edition.editRevision, 970003);
  expect(warning).toMatchObject({ duplicateGameId: other.id, steamEvidence: 'exact' });
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(table.getByRole('link', { name: duplicate.name })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await table.getByRole('link', { name: duplicate.name }).click();
  const editor = page.getByRole('region', { name: 'Edit Game Details' });
  await editor.getByRole('button', { name: 'Preview IGDB 970003' }).click();
  await expect(editor.getByRole('link', { name: /Compare the other edition/ }))
    .toHaveAttribute('href', '/games/' + other.id);
  await page.goBack();
  await expect(table.getByText(/970003/)).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1050 });
  const pending = await draft(alpine.id);
  expect(pending.edition.igdbId).toBeUndefined();
  await call(link(alpine.id), 409, { igdbId: 972201 });
  await preview(alpine.id, pending.edition.editRevision, 972120, 409);

  await table.getByRole('link', { name: alpine.name, exact: true }).click();
  await expect(page).toHaveURL(app + reviewEdition(alpine.id));
  await expect(editor.getByRole('button', { name: 'Preview IGDB 972201' })).toBeVisible();
  await editor.getByRole('button', { name: 'Preview IGDB 972202' }).click();
  const choice = editor.getByRole('region', { name: 'Review IGDB Match' });
  await expect(choice).toContainText('Fixture Alpine Deluxe');
  await expect(choice).toContainText('Nintendo');
  await expect(choice.getByRole('img')).toHaveCount(0);
  await choice.screenshot({ path: '/artifacts/steam-igdb-preview.png', animations: 'disabled' });
  expect(await draft(alpine.id)).toEqual(pending);
  await choice.getByRole('button', { name: 'Confirm IGDB Match' }).click();
  await expect(editor).toBeHidden();
  const saved = await call(item(alpine.id));
  expect(saved).toMatchObject({
    name: alpine.name, appid: 201, igdbId: 972202, genres: alpine.genres, headerImage: alpine.headerImage,
    ownerCount: alpine.ownerCount, priceOverview: alpine.priceOverview, usPrices: alpine.usPrices,
  });
  expect(saved.availability.platforms).toContain('Nintendo');
  expect((await call(steamQueue)).items.some(row => row.id === alpine.id)).toBe(false);
  expect((await call(item(duplicate.id))).igdbId).toBeUndefined();
  expect(await call(item(other.id))).toEqual(other);
  expect((await call(steamDetail(205))).igdbId).toBeUndefined();

  // Retrying discovery must neither replace a manual choice nor re-link a Steam edition.
  const repeated = await runJob({ kind: 'steam-igdb' });
  expect(repeated.linked).toBe(0);
  expect(repeated.changes.some(row => [peak.id, alpine.id].includes(row.gameId))).toBe(false);
  expect(await call(item(alpine.id))).toEqual(saved);
  await verifyPeak(page, session, peak);
  await runJob({ kind: 'metadata', appIds: [780120] });
  const refreshed = await call(item(peak.id));
  expect(refreshed).toMatchObject({
    appid: 780120, igdbId: 972120, shortDescription: 'Metadata from the Steam fixture.',
    notes: peak.notes, totalPlaytimeMinutes: 120, availability: peakAvailability,
  });
  expect(refreshed.listings.find(row => row.store.storeId === 'gog').store).toMatchObject({
    source: 'Manual', url: 'https://www.gog.com/game/peak_corrected',
  });
  expect((await draft(peak.id)).excludedStoreIds).toEqual(['googleplay']);
  const requests = (await call(identity + '/observations')).filter(row => row.kind === 'igdb-steam');
  expect(requests.flatMap(row => row.ids).filter(id => id === 780120)).toEqual([780120]);
});

test('one edition without a Steam product requires an explicit preview and confirmation even on a phone', async ({ page }) => {
  const { call, runJob } = await admin(page);
  const game = await call(steamDetail(202));
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(reviewEdition(game.id));
  const editor = page.getByRole('region', { name: 'Edit Game Details' });
  const match = editor.getByRole('button', { name: 'Match by Steam App ID' });
  expect(await runJob({ kind: 'steam-igdb', gameId: game.id }, match)).toMatchObject({
    checked: 1, linked: 0, unmatched: 1, failed: 0,
  });
  await expect(editor.getByText(/No exact Steam match was found/)).toBeVisible();
  const search = editor.getByLabel('IGDB Title or ID');
  await search.fill(game.name);
  await editor.getByRole('button', { name: 'Find Matches' }).click();
  await editor.getByRole('button', { name: 'Preview Fixture Free' }).click();
  const review = editor.getByRole('region', { name: 'Review IGDB Match' });
  await expect(review).toContainText('IGDB can’t confirm a unique Steam product');
  await expect(review).toContainText('972302');
  expect((await call(item(game.id))).igdbId).toBeUndefined();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  await review.getByRole('button', { name: 'Confirm IGDB Match' }).click();
  await expect(editor).toBeHidden();
  expect(await call(item(game.id))).toMatchObject({
    name: game.name, appid: 202, igdbId: 972302, isFree: true, steamOffer: game.steamOffer,
    availability: { platforms: ['PC', 'Nintendo'], stores: ['Steam', 'Nintendo'] },
  });
});

async function waitForAutomaticMatch(call, appId, igdbId) {
  let game;
  await expect.poll(async () => {
    game = await call(steamDetail(appId));
    return game.igdbId;
  }, { timeout: 30000, message: 'Waiting for automatic IGDB discovery for Steam ' + appId }).toBe(igdbId);
  expect(game.availability.platforms).toContain('Nintendo');
  expect(game.availability.stores).toEqual(['Steam', 'Nintendo']);
  expect(game.listings.find(row => row.store.name === 'Nintendo').store).toMatchObject({
    source: 'IGDB', url: 'https://www.nintendo.com/us/store/products/fixture-' + igdbId + '-switch/',
  });
  return game;
}

test('a new Steam library game picks up its IGDB platforms without a separate backfill', async ({ page }) => {
  const { call, runJob } = await admin(page);
  await call(steamDetail(206), 404);
  await runJob({ kind: 'libraries', steamIds: [firstSteamId], appIds: [206] });
  const game = await waitForAutomaticMatch(call, 206, 972206);
  expect(game).toMatchObject({
    name: 'Fixture Imported', shortDescription: 'Metadata from the Steam fixture.', ownerCount: 1,
    ownerPlatforms: { [firstSteamId]: ['Steam'] }, playtimeByUser: { [firstSteamId]: { playtime_forever: 125 } },
  });
  expect(await call('/api/steam/games/206/achievement-progress')).toContainEqual(
    expect.objectContaining({ steamId: firstSteamId, status: 'synced' }));
});

test('a manually added Steam app gains IGDB listings and retains its admin overrides', async ({ page }) => {
  const { call, headers, runJob } = await admin(page);
  const name = 'Member Racer (group edition)';
  const response = await page.request.post('/api/Games/manual', {
    headers, multipart: { AppId: '780106', Name: name, Cover: coverPng },
  });
  await expect(response).toBeOK();
  const saved = await response.json();
  const game = await waitForAutomaticMatch(call, 780106, 972106);
  expect(game).toMatchObject({ id: saved.id, name, headerImage: saved.headerImage });
  await runJob({ kind: 'metadata', appIds: [780106] });
  expect(await call(item(saved.id))).toMatchObject({
    igdbId: 972106, name, headerImage: saved.headerImage, availability: game.availability,
  });
});

test('a Playnite Steam import matches by ID before fetching Steam metadata and retains the match after refresh', async ({ page }) => {
  const { call, headers, runJob } = await admin(page);
  const response = await page.request.post('/api/Games/playnite', {
    headers, multipart: {
      steamId: firstSteamId,
      file: { name: 'steam.csv', mimeType: 'text/csv', buffer: Buffer.from(
        'Name,Sources,Game Id,Time Played\nCoastal Courier,Steam,780107,5400\nFixture Blocklisted,Steam,205,100000\n') },
    },
  });
  await expect(response).toBeOK();
  expect(await response.json()).toMatchObject({ imported: 1, skipped: 1 });
  const before = await waitForAutomaticMatch(call, 780107, 972107);
  expect(before).toMatchObject({ name: 'Coastal Courier', totalPlaytimeMinutes: 90 });
  // Merging a Playnite import before fetching Steam details must not hide it
  // from either the review table, Select All or the scoped pending job.
  const pair = { sourceId: before.id, targetId: editionId(2) };
  const check = await call('/api/Games/merge-preview', 200, [pair]);
  await call('/api/Games/merge', 204, { ...pair, expectedRevision: check.revision });
  try {
    const pending = metadata + '/pending-steam';
    expect(await call(pending)).toContain(780107);
    expect((await call(metadata + '/unlinked')).items.some(row => row.id === before.id)).toBe(true);
    await runJob([780107], null, pending);
    expect(await call(pending)).not.toContain(780107);
  } finally {
    const history = await call('/api/Games/merge-history');
    await call('/api/Games/undo-merge', 204, { expectedRevision: history.revision, revision: history.items[0].revision });
  }
  expect(await call(item(before.id))).toMatchObject({
    appid: 780107, igdbId: 972107, name: 'Coastal Courier', shortDescription: 'Metadata from the Steam fixture.',
    totalPlaytimeMinutes: 90, availability: before.availability,
  });
  expect((await call(steamDetail(205))).igdbId).toBeUndefined();
  const requests = (await call(identity + '/observations')).filter(row => row.kind === 'igdb-steam');
  expect(requests.flatMap(row => row.ids).filter(id => id === 780107)).toEqual([780107]);
  expect(requests.flatMap(row => row.ids)).not.toContain(205);
});

test('an IGDB product change preserves the last verified platforms and links until the listing agrees again', async ({ page }) => {
  const { call, draft, headers, runJob } = await admin(page);
  const response = await page.request.post('/api/Games/manual', {
    headers, multipart: { AppId: '780108', Name: 'Fixture Crossing' },
  });
  await expect(response).toBeOK();
  const original = await waitForAutomaticMatch(call, 780108, 972108);
  const refresh = { kind: 'availability', gameId: original.id };
  expect(await runJob(refresh)).toMatchObject({ checked: 1, updated: 0, ambiguous: 1 });
  const changed = await call(item(original.id));
  expect(changed).toMatchObject({ appid: 780108, igdbId: 972108, availability: original.availability, listings: original.listings });
  expect(changed.steamIgdbConflictAt).toBeUndefined();
  expect((await draft(original.id)).steamIgdbStatus).toBe('conflict');
  expect((await call(steamQueue)).items.find(row => row.id === original.id)).toMatchObject({
    steamIgdbStatus: 'conflict', steamIgdbCandidates: [972108],
  });
  await page.goto(reviewEdition(original.id));
  await expect(page.getByText(/IGDB no longer confirms this Steam product/)).toBeVisible();
  expect(await runJob({ kind: 'steam-igdb', gameId: original.id })).toMatchObject({ checked: 0, linked: 0 });
  expect(await runJob(refresh)).toMatchObject({ checked: 1, updated: 1, ambiguous: 0 });
  expect((await draft(original.id)).steamIgdbStatus).toBe('automatic');
  expect((await call(steamQueue)).items.some(row => row.id === original.id)).toBe(false);
  expect((await call(item(original.id))).availability).toEqual(original.availability);
});

test('PEAK headers support SteamGridDB Heroes by Steam app and title, with separate artist links', async ({ page }) => {
  const { draft, edit } = await admin(page);
  const id = editionId(21);
  const original = await draft(id);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/games/' + id);
  await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Edit Game Details' });
  await panel.getByText('Artwork', { exact: true }).click();
  await expect(panel.getByText(/Optional vertical box art in Game Details/)).toBeVisible();
  await panel.getByText('Find Artwork on SteamGridDB', { exact: true }).click();
  const headers = panel.getByRole('button', { name: 'Find Headers' });
  await headers.click();
  await expect(panel.getByRole('link', { name: 'Grid Artist' })).toHaveAttribute('href', 'https://www.steamgriddb.com/grid/1');
  const heroes = panel.getByRole('button', { name: 'Heroes', exact: true });
  await heroes.click();
  const artist = panel.getByRole('link', { name: 'Peak Artist' });
  await expect(artist).toHaveAttribute('href', 'https://www.steamgriddb.com/hero/9');
  await expect(panel.getByRole('button', { name: 'Use as Header', exact: true })).toBeEnabled();
  await panel.getByRole('button', { name: 'Search SteamGridDB' }).click();
  await expect(headers).toHaveCount(2);
  await headers.last().click();
  await expect(panel).toContainText('1 (content tags)');
  await expect(heroes).toHaveAttribute('aria-pressed', 'true');
  await expect(artist).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await panel.getByRole('button', { name: 'Use as Header', exact: true }).click();
  await panel.getByRole('button', { name: 'Save Changes' }).click();
  await expect(panel).toBeHidden();
  const saved = await draft(id);
  expect(saved.headerArt).toMatchObject({
    source: 'SteamGridDB', steamGridType: 'hero', imageId: '9', width: 1280, height: 413, author: 'Peak Artist',
  });
  expect(saved.edition.portraitImage).toBe(original.edition.portraitImage);
  await page.reload();
  await expect(page.locator('.detail-hero .art-credit a').first()).toHaveAttribute('href', 'https://www.steamgriddb.com/hero/9');
  await expect.poll(() => page.locator('.detail-hero > img').evaluate(img => img.naturalWidth)).toBe(1280);
  await edit(id, saved.edition.editRevision, { restoreFields: ['headerImage'] });
  expect((await draft(id)).edition.headerImage).toBe(original.edition.headerImage);
});
