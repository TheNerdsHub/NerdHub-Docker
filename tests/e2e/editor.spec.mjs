import { expect, test } from '@playwright/test';
import { answerConfirmation, botToken, coverPng, firstSteamId, restrictNetwork, secondSteamId, signIn } from './support.mjs';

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
    await write(id, { expectedRevision: partial.edition.editRevision,
      restoreFields: ['name', 'headerImage', 'genres', 'releaseDate'], portrait: { action: 'remove' } });
    const restored = await read(api + '/' + app);
    expect(restored).toMatchObject({ name: 'Aurora Editor Deluxe', headerImage: refreshed.defaults.headerImage,
      genres: [{ description: 'Action' }], website: data.website });
    expect(restored.portraitImage).toBeFalsy();
    expect(restored).not.toHaveProperty('providerDefaults');
    expect((await page.request.get(saved.edition.headerImage)).status()).toBe(404);
    expect((await page.request.get(saved.edition.portraitImage)).status()).toBe(404);

    // Steam dates aren't necessarily ISO. Only the flag is being changed here.
    await page.goto('/games/' + id);
    await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
    const panel = page.getByRole('region', { name: 'Edit Game Details' });
    await panel.getByText('Descriptions, Credits & Tags', { exact: true }).click();
    await expect(panel.getByLabel('Release Date', { exact: true })).toHaveValue('Nov 16, 2004');
    await panel.getByRole('checkbox', { name: 'Coming Soon' }).check();
    await panel.getByRole('button', { name: 'Save Changes' }).click();
    await expect(panel).toBeHidden();
    const flagged = await draft(id);
    expect(flagged.edition.releaseDate).toEqual({ date: 'Nov 16, 2004', comingSoon: true });
    expect(flagged.defaults.releaseDate).toEqual({ date: 'Nov 16, 2004', comingSoon: false });
  } finally {
    await remove(api + '/' + app);
  }
});

test('source edits and restores preserve implicit copies and leave additional links removable', async ({ page }) => {
  const { create, draft, write, remove } = await editor(page);
  const game = { Name: 'Polar Freight', Platform: 'GOG' };
  const { id, editRevision } = await create({ ...game, 'Owners[0].SteamId': firstSteamId, 'Owners[0].PlaytimeMinutes': '90' });
  try {
    await write(id, { expectedRevision: editRevision, librarySource: 'Xbox' });
    expect((await draft(id)).edition).toMatchObject({
      librarySource: 'Xbox', ownerPlatforms: { [firstSteamId]: ['GOG'] }, totalPlaytimeMinutes: 90,
    });
    // This addition records a link with a null platform, which currently inherits Xbox.
    const added = await create({ ...game, ExistingGameId: id, 'Owners[0].SteamId': secondSteamId });
    await write(id, { expectedRevision: added.editRevision, restoreFields: ['librarySource'] });
    const restored = (await draft(id)).edition;
    expect(restored.librarySource).toBeFalsy();
    expect(restored.ownerPlatforms).toEqual({ [firstSteamId]: ['GOG'], [secondSteamId]: ['Xbox'] });

    await write(id, { expectedRevision: restored.editRevision, platformName: 'PC',
      ownerLinks: [{ steamId: firstSteamId, platform: 'Steam' }] });
    const linked = (await draft(id)).edition;
    expect(linked.ownerPlatforms).toEqual({ [firstSteamId]: ['GOG', 'Steam'], [secondSteamId]: ['Xbox'] });
    await write(id, { expectedRevision: linked.editRevision, ownerLinks: [] });
    expect((await draft(id)).edition).toMatchObject({ ownerPlatforms: restored.ownerPlatforms, totalPlaytimeMinutes: 90 });
  } finally {
    await remove(endpoint(id));
  }
});

test('changing the displayed source preserves a legacy Steam copy', async ({ page }) => {
  const { draft, read, write } = await editor(page);
  const { id } = await read(api + '/201');
  const original = (await draft(id)).edition;
  expect(original.ownerPlatforms[firstSteamId]).toContain('Steam');
  await write(id, { expectedRevision: original.editRevision, librarySource: 'GOG' });
  try {
    const changed = (await draft(id)).edition;
    expect(changed.librarySource).toBe('GOG');
    expect(changed.ownerPlatforms).toEqual(original.ownerPlatforms);
  } finally {
    await write(id, { expectedRevision: original.editRevision + 1, restoreFields: ['librarySource'] });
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
      const change = { expectedRevision: edition.edition.editRevision, name: 'Aurora Special Reissue', header: upload,
        storefronts: [{ name: 'Xbox', url: 'https://www.xbox.com/game/aurora' }],
        searchAliases: ['Polar twins', 'Polar twins DX'] };
      await write(left.id, change, 409);
      await write(left.id, { ...change, expectedRootId: right.id });
      await write(right.id, { expectedRevision: right.editRevision, searchAliases: ['Polar twins'],
        storefronts: [{ name: 'PlayStation', url: 'https://store.playstation.com/game/aurora' }] });
      expect(await read('/api/catalog?search=polar+twins')).toMatchObject({ total: 1, items: [{ id: right.id }] });
      expect(await read('/api/catalog?search=twins+dx')).toMatchObject({ total: 1, items: [{ id: right.id }] });
      expect((await draft(right.id)).edition).toMatchObject({ name: right.name, headerImage: null });
      expect((await draft(left.id)).edition.name).toBe(change.name);
      await page.goto('/games/' + right.id);
      const hero = page.locator('.detail-hero');
      await expect(hero.locator('.availability')).toContainText('PlayStation');
      await expect(hero.locator('.availability')).not.toContainText('Xbox');
      await expect(hero).not.toContainText('Showing the main edition');
      await expect(hero).not.toContainText('Owners are combined');
      const editions = page.getByRole('region', { name: 'Merged Entries' });
      await editions.scrollIntoViewIfNeeded();
      await expect(editions).toBeInViewport();
      await expect(editions.locator('[aria-current="page"]')).toContainText('From PlayStation');
      const sibling = editions.getByRole('link', { name: change.name });
      await expect(sibling).toHaveAccessibleDescription(/Xbox.*From Xbox/);
      await editions.screenshot({ path: '/artifacts/availability-editions.png', animations: 'disabled' });
      await sibling.press('Enter');
      await expect(page).toHaveURL(new RegExp('/games/' + left.id + '$'));
      await expect(hero.locator('.availability')).toContainText('Xbox');
      await expect(hero).not.toContainText('Showing ' + change.name);
      await expect(editions.locator('[aria-current="page"]')).toContainText(change.name);
      await expect(page.locator('#storefronts').getByRole('link', { name: 'Xbox' })).toBeVisible();
      await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
      const form = page.getByRole('region', { name: 'Edit Game Details' });
      const selection = form.getByLabel('Edition to Edit');
      const title = form.getByLabel('Game Title', { exact: true });
      await expect(selection).toHaveValue(left.id);
      await expect(title).toHaveValue(change.name);
      await title.fill('Unsaved sibling');
      await selection.selectOption(right.id);
      await answerConfirmation(page, 'No', /Discard the unsaved changes to this edition/);
      await expect(selection).toHaveValue(left.id);
      await expect(title).toHaveValue('Unsaved sibling');
      await selection.selectOption(right.id);
      await answerConfirmation(page, 'Yes', /Discard the unsaved changes to this edition/);
      await expect(title).toHaveValue(right.name);
      await selection.selectOption(left.id);
      await expect(title).toHaveValue(change.name);
      await title.fill('Unsaved before Party Play');
      await form.getByText('Related Settings', { exact: true }).click();
      await form.getByRole('button', { name: 'Edit Party Play' }).click();
      await answerConfirmation(page, 'No', /Discard the draft and open Party Play settings/);
      await expect(title).toHaveValue('Unsaved before Party Play');
      await form.getByRole('button', { name: 'Edit Party Play' }).click();
      await answerConfirmation(page, 'Yes', /Discard the draft and open Party Play settings/);
      await expect(page.getByLabel('Edition to Review')).toHaveValue(left.id);
    } finally {
      const history = await read(api + '/merge-history');
      await post(api + '/undo-merge', { expectedRevision: history.revision, revision: history.items[0].revision });
    }
    const restored = await draft(left.id);
    expect((await read('/api/catalog?search=polar+twins')).total).toBe(2);
    expect(restored).toMatchObject({ rootId: left.id, edition: { name: 'Aurora Special Reissue', headerImage: expect.stringMatching(/cover/) } });
    expect((await draft(right.id)).edition).toMatchObject({ name: right.name, headerImage: null });
    await write(left.id, { expectedRevision: restored.edition.editRevision, name: 'Old root', expectedRootId: right.id }, 409);
  } finally {
    await remove(endpoint(left.id));
    await remove(endpoint(right.id));
  }
});

test('keyboard editing protects a draft on toggle and returns focus after cancel or save', async ({ page }) => {
  const { create, remove } = await editor(page);
  const { id } = await create({ Name: 'Keyboard Edition', Platform: 'Amiga' });
  try {
    await page.goto('/games/' + id);
    const edit = page.getByRole('button', { name: 'Edit Game', exact: true });
    const form = page.getByRole('region', { name: 'Edit Game Details' });
    const title = form.getByLabel('Game Title', { exact: true });
    await edit.press('Enter');
    await expect(form.locator('details[open] > summary')).toHaveText(['Basic Information']);
    await title.fill('Unsaved title');
    await edit.press('Space');
    await answerConfirmation(page, 'Escape', /Discard the unsaved changes to this edition/);
    await expect(edit).toBeFocused();
    await expect(title).toHaveValue('Unsaved title');
    await edit.press('Space');
    await answerConfirmation(page, 'Yes', /Discard the unsaved changes to this edition/);
    await expect(form).toHaveCount(0);
    await expect(edit).toBeFocused();

    await edit.press('Enter');
    await expect(title).toHaveValue('Keyboard Edition');
    await title.fill('Cancelled title');
    await form.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
    await expect(form).toHaveCount(0);
    await expect(edit).toBeFocused();

    await edit.press('Enter');
    await expect(title).toHaveValue('Keyboard Edition');
    await title.fill('Saved by keyboard');
    await title.press('Enter');
    await expect(page.getByRole('heading', { name: 'Saved by keyboard' })).toBeVisible();
    await expect(form).toHaveCount(0);
    await expect(edit).toBeFocused();
  } finally {
    await remove(endpoint(id));
  }
});

test('phone editor previews uploads and updates cards, both tabs and Discord without leaking admin defaults', async ({ page, context }) => {
  const { create, read, remove } = await editor(page);
  const { id } = await create({ Name: 'Winter Edition', Platform: 'Amiga' });
  const other = await context.newPage();
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    const path = '/games/' + id;
    await other.goto(path);
    await expect(other.getByRole('heading', { name: 'Winter Edition' })).toBeVisible();
    await page.goto(path);
    const edit = page.getByRole('button', { name: 'Edit Game', exact: true });
    await edit.click();
    const form = page.getByRole('region', { name: 'Edit Game Details' });
    await form.getByLabel('Game Title', { exact: true }).fill('Winter Edition Deluxe');
    await form.getByLabel('Summary', { exact: true }).fill('Two compatible formats.');
    await form.getByLabel('Library Source').fill('GOG');
    await form.getByText('Descriptions, Credits & Tags', { exact: true }).click();
    await form.getByLabel('Detailed Description').fill('Arctic overview');
    await form.getByLabel('Developers').fill('Jess\nJo');
    await form.getByLabel('Genres').fill('Mystery');
    await form.getByLabel('Release Date', { exact: true }).fill('2026-12-29');
    await form.getByLabel('Website', { exact: true }).fill('https://example.org/winter');
    await form.getByText('Systems & Requirements', { exact: true }).click();
    await form.getByRole('checkbox', { name: 'Linux' }).check();
    await form.getByLabel('Linux Minimum').fill('2 GB');
    await form.getByLabel('Linux Recommended').fill('8 GB');
    await form.getByLabel('Controller Support').selectOption('full');
    await form.getByLabel('Supported Languages').fill('English');
    await form.getByText('Store Links', { exact: true }).click();
    await form.getByRole('button', { name: 'Add Store Link' }).click();
    await form.getByLabel('Store 1', { exact: true }).fill('GOG');
    await form.getByLabel('Product Link 1').fill('https://www.gog.com/game/winter');
    await form.getByText('Artwork', { exact: true }).click();
    const header = form.getByLabel('Upload Header');
    await header.setInputFiles({ ...coverPng, buffer: Buffer.from('invalid') });
    await expect(form.getByRole('alert')).toContainText('could not be decoded');
    await header.setInputFiles(coverPng);
    await expect(form.getByAltText('Header preview')).toBeVisible();
    await form.getByLabel('Upload Portrait').setInputFiles(coverPng);
    await expect(form.getByAltText('Portrait preview')).toBeVisible();
    await expect(form.getByText('2 × 2')).toHaveCount(2);
    const collapse = form.getByRole('button', { name: 'Collapse All' });
    const expand = form.getByRole('button', { name: 'Expand All' });
    await collapse.press('Space');
    await expect(collapse).toBeFocused();
    await expect(form.locator('details[open]')).toHaveCount(0);
    await expect(form.getByLabel('Game Title', { exact: true })).toBeHidden();
    const actions = form.locator(':scope > footer:last-child');
    await expect(actions.getByRole('button', { name: 'Save Changes' })).toBeVisible();
    await expect(actions.getByRole('button', { name: 'Cancel' })).toBeVisible();
    await form.screenshot({ path: '/artifacts/edit-game-sections.png', animations: 'disabled' });
    await form.getByText('Additional Owners', { exact: true }).press('Enter');
    await expect(form.locator('details[open]')).toHaveCount(1);
    await expand.press('Enter');
    await expect(form.locator('details:not([open])')).toHaveCount(0);
    await expect(form.getByLabel('Product Link 1')).toHaveValue('https://www.gog.com/game/winter');
    await expect(form.getByAltText('Header preview')).toBeVisible();
    expect(await form.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await form.screenshot({ path: '/artifacts/game-editor-375.png' });
    const title = form.getByLabel('Game Title', { exact: true });
    await title.fill('');
    await collapse.click();
    await form.getByRole('button', { name: 'Save Changes' }).click();
    await expect(title).toBeFocused();
    await title.fill('Winter Edition Deluxe');
    await collapse.click();
    await form.getByRole('button', { name: 'Save Changes' }).click();
    await expect(form).toHaveCount(0);
    for (const tab of [page, other]) {
      await tab.bringToFront();
      await expect(tab.getByRole('heading', { name: 'Winter Edition Deluxe' })).toBeVisible();
      await expect(tab.locator('.detail-hero img')).toHaveAttribute('src', /slot=header/);
      await expect(tab.getByAltText('Winter Edition Deluxe cover')).toHaveAttribute('src', /slot=portrait/);
      await expect(tab.getByRole('link', { name: 'GOG', exact: true })).toHaveAttribute('href', 'https://www.gog.com/game/winter');
      await expect(tab.getByText('Jess, Jo')).toBeVisible();
      await expect(tab.getByText('Arctic overview')).toBeVisible();
      await expect(tab.locator('.requirements')).toContainText('8 GB');
    }
    const game = await read(endpoint(id));
    expect(game).toMatchObject({ platforms: { linux: true }, releaseDate: { date: '2026-12-29' },
      supportedLanguages: 'English', controllerSupport: 'full', publishers: null });
    expect(game).not.toHaveProperty('manualFields');
    await other.goto('/games?q=Winter%20Edition%20Deluxe');
    const card = other.locator('main a[href="' + path + '"]');
    await expect(card).toContainText('Two compatible formats.');
    await expect(card.locator('img')).toHaveAttribute('src', /slot=header/);
    const lookup = await page.request.get('/api/game-lookup?name=Winter%20Edition%20Deluxe',
      { headers: { Authorization: 'Bearer ' + botToken } });
    expect((await lookup.json()).game).toMatchObject({ name: game.name, headerImage: game.headerImage });
    await page.bringToFront();
    await edit.click();
    await form.getByText('Artwork', { exact: true }).click();
    await form.getByRole('button', { name: 'Remove Portrait' }).click();
    await form.getByRole('button', { name: 'Save Changes' }).click();
    await expect(form).toHaveCount(0);
    await expect(page.locator('.detail-hero img')).toHaveAttribute('src', game.headerImage);
    await expect(page.getByAltText('Winter Edition Deluxe cover')).toHaveCount(0);
  } finally {
    await other.close();
    await remove(endpoint(id));
  }
});

test('an in-flight save locks its own editor and cannot dismiss a newer edition draft', async ({ page }) => {
  const { post, create, read, remove } = await editor(page);
  const primary = await create({ Name: 'Seaside Standard', Platform: 'PC' });
  const other = await create({ Name: 'Seaside Deluxe', Platform: 'Xbox' });
  const release = Promise.withResolvers();
  const pending = Promise.withResolvers();
  try {
    const pair = { sourceId: other.id, targetId: primary.id };
    const preview = await post(api + '/merge-preview', [pair], 200);
    await post(api + '/merge', { ...pair, expectedRevision: preview.revision });
    try {
      await page.route('**' + endpoint(primary.id) + '/details', async route => {
        pending.resolve();
        await release.promise;
        await route.continue();
      });
      const toggle = page.getByRole('button', { name: 'Edit Game', exact: true });
      const title = page.getByLabel('Game Title', { exact: true });
      await page.goto('/games/' + primary.id);
      await toggle.click();
      await title.fill('Seaside Revised');
      await page.getByRole('button', { name: 'Save Changes' }).click();
      await pending.promise;
      await expect(toggle).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
      await page.locator(`a[href="/games/${other.id}"]`).click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();
      await expect(title).toHaveValue(other.name);
      await title.fill('A separate draft');
      release.resolve();
      await expect(page.getByRole('heading', { name: 'Seaside Revised', exact: true })).toBeVisible();
      await expect(title).toHaveValue('A separate draft');
      await expect(toggle).toBeEnabled();
      expect((await read(endpoint(other.id) + '/editor')).edition.name).toBe(other.name);
    } finally {
      release.resolve();
      const history = await read(api + '/merge-history');
      await post(api + '/undo-merge', { expectedRevision: history.revision, revision: history.items[0].revision });
    }
  } finally {
    await remove(endpoint(other.id));
    await remove(endpoint(primary.id));
  }
});

test('a background edit leaves the open draft intact and a stale save can only be discarded', async ({ page, context }) => {
  const { create, remove } = await editor(page);
  const { id } = await create({ Name: 'Winter Classic', Platform: 'Amiga' });
  const other = await context.newPage();
  try {
    for (const tab of [page, other]) {
      await tab.goto('/games/' + id);
      await tab.getByRole('button', { name: 'Edit Game', exact: true }).click();
      await tab.getByLabel('Game Title', { exact: true }).fill(tab === page ? 'Losing Draft' : 'Winning Draft');
    }
    await other.getByRole('button', { name: 'Save Changes' }).click();
    await expect(other.getByRole('heading', { name: 'Winning Draft' })).toBeVisible();
    await page.bringToFront();
    await expect(page.getByLabel('Game Title', { exact: true })).toHaveValue('Losing Draft');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByRole('alert')).toContainText('changed');
    await page.getByRole('button', { name: 'Discard My Changes and Reload' }).click();
    await expect(page.getByRole('heading', { name: 'Winning Draft' })).toBeVisible();
  } finally {
    await other.close();
    await remove(endpoint(id));
  }
});

test('mobile editor corrects, hides and restores automatic store links independently', async ({ page }) => {
  const { read, draft, write } = await editor(page);
  const { items } = await read('/api/catalog?search=Local%20fixture%2050');
  const { id } = items.find(item => item.name === 'Local fixture 50');
  const original = await draft(id);
  expect(original.manualFields).not.toContain('storefronts');
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/games/' + id);
  const panel = page.getByRole('region', { name: 'Edit Game Details' });
  const button = name => panel.getByRole('button', { name, exact: true });
  const open = async () => {
    await page.getByRole('button', { name: 'Edit Game', exact: true }).click();
    await panel.getByText('Store Links', { exact: true }).click();
  };
  const save = async () => {
    await button('Save Changes').click();
    await expect(panel).toHaveCount(0);
    return draft(id);
  };
  try {
    await open();
    await button('Hide Xbox').click();
    await button('Edit Link for Microsoft Store').click();
    await expect(panel.getByLabel('Product Link 1')).toBeFocused();
    const url = 'https://www.microsoft.com/store/revised';
    await panel.getByLabel('Product Link 1').fill(url);
    await expect(button('Restore Xbox')).toBeVisible();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const edited = await save();
    expect(edited.excludedStoreIds).toEqual(['xbox']);
    expect(edited.edition.storefronts).toMatchObject([{ storeId: 'microsoft', source: 'Manual', url }]);

    await open();
    await button('Use IGDB for Microsoft Store').click();
    const partial = await save();
    expect(partial.excludedStoreIds).toEqual(['xbox']);
    expect(partial.edition.storefronts).toMatchObject([{ storeId: 'microsoft', source: 'IGDB', productId: 'pc' }]);

    await open();
    await button('Restore Xbox').click();
    await expect(button('Hide Xbox')).toBeVisible();
    const restored = await save();
    expect(restored.edition.storefronts).toEqual(original.edition.storefronts);
    expect(restored.manualFields).not.toContain('storefronts');
  } finally {
    const current = await draft(id);
    if (current.manualFields.includes('storefronts')) {
      await write(id, { expectedRevision: current.edition.editRevision, restoreFields: ['storefronts'] });
    }
  }
});
