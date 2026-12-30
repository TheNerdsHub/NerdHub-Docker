import { expect, test } from '@playwright/test';
import { firstSteamId, restrictNetwork, signIn } from './support.mjs';

test.beforeEach(async ({ context }) => restrictNetwork(context));

test('platform profiles show service icons, relevant URL inputs and editable saved links', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'member') };
  const profile = async () => (await page.request.get('/api/profile')).json();
  const original = await profile();
  const handles = [
    ['Nintendo', 'nintendo', '0001-0023-0456', 'Friend code or handle'],
    ['Epic Games', 'epic', 'Player.01', 'Epic display name'],
    ['Meta', 'meta', 'First_Zero', 'Meta Horizon username'],
    ['Battle.net', 'battlenet', 'Player#0001', 'BattleTag including the # suffix'],
    ['Riot', 'riot', 'Player One#NA1', 'Riot ID (Name#Tag)'],
    ['Ubisoft Connect', 'ubisoft', 'Ubi.Player'],
    ['PlayStation', 'playstation', 'Player_02'],
    ['Plex', 'plex', 'PlexPlayer'],
  ];
  const edit = page.getByRole('button', { name: 'Edit Profile' });
  const group = name => page.getByRole('group', { name, exact: true });
  const copy = name => page.getByRole('button', { name: 'Copy ' + name + ' Handle' });
  const link = name => page.getByRole('link', { name: 'Open ' + name + ' Profile' });
  const save = async () => {
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(edit).toBeVisible();
    await page.reload();
    await expect(edit).toBeVisible();
  };
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: text => { window.testClipboard = text; } } });
  });
  await page.goto('/profile');
  try {
    await edit.click();
    for (const name of ['Steam', 'GOG', 'Xbox', 'Discord']) {
      await expect(group(name).getByLabel('Profile URL')).toBeVisible();
      await expect(group(name).locator('legend svg[data-icon="' + name.toLowerCase() + '"]')).toBeVisible();
    }
    for (const [name, id, username, hint] of handles) {
      const field = group(name).getByLabel('Username');
      if (hint) await expect(field).toHaveAttribute('placeholder', hint);
      await expect(group(name).locator('legend svg[data-icon="' + id + '"]')).toBeVisible();
      await field.fill(username);
      await expect(group(name).getByLabel('Profile URL')).toHaveCount(0);
      await expect(group(name).getByRole('checkbox')).not.toBeChecked();
    }
    await save();
    for (const [name, id, username] of handles) {
      await expect(page.getByRole('heading', { name, exact: true }).locator('svg[data-icon="' + id + '"]')).toBeVisible();
      await copy(name).click();
      expect(await page.evaluate(() => window.testClipboard)).toBe(username);
      await expect(link(name)).toHaveCount(0);
    }

    // Simulate URLs already saved before the editor switched to username-only fields.
    const saved = await profile();
    for (const [, id] of handles) saved.platforms[id].url = 'https://example.org/old/' + id;
    const legacy = await page.request.put('/api/profile', { headers,
      data: { revision: saved.revision, displayName: saved.displayName, platforms: saved.platforms } });
    expect(legacy.ok()).toBe(true);
    await page.reload();
    await edit.click();
    for (const [name, id, username] of handles) {
      await expect(group(name).getByLabel('Profile URL')).toHaveValue('https://example.org/old/' + id);
      await group(name).getByLabel('Username').fill(id === 'meta' ? '' : username + '2');
      await group(name).getByLabel('Profile URL').fill('https://example.org/' + id);
    }
    await save();
    for (const [name, id, username] of handles) {
      await expect(link(name)).toHaveAttribute('href', 'https://example.org/' + id);
      if (id === 'meta') await expect(copy(name)).toHaveCount(0);
      else await expect(page.getByText(username + '2', { exact: true })).toBeVisible();
    }
    await edit.click();
    for (const [name] of handles) {
      await group(name).getByLabel('Username').clear();
      await group(name).getByLabel('Profile URL').clear();
    }
    await save();
    const cleared = await profile();
    for (const [name, id] of handles) {
      await expect(copy(name)).toHaveCount(0);
      await expect(link(name)).toHaveCount(0);
      expect(cleared.platforms[id]).toBeUndefined();
    }
    await edit.click();
    for (const [name] of handles) await expect(group(name).getByLabel('Profile URL')).toHaveCount(0);
  } finally {
    const restored = await page.request.put('/api/profile', { headers,
      data: { revision: (await profile()).revision, displayName: original.displayName, platforms: original.platforms } });
    expect(restored.ok()).toBe(true);
  }
});

test('platform registry edits change an existing card, picker and private profile without a restart', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const admin = '/admin?section=platforms';
  const read = async () => (await page.request.get('/api/platforms/admin')).json();
  const original = await read();
  const title = 'Museum of Forgotten Machines';
  const created = await page.request.post('/api/Games/manual', {
    headers, multipart: { Name: title, Platform: 'Retro-One', Description: 'A platform mapping fixture.' },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  const button = name => page.getByRole('button', { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const previewAndSave = async () => {
    await button('Preview Changes').click();
    await expect(page.getByRole('region', { name: 'Preview Changes' })).toContainText('1 game affected');
    await button('Confirm Save').click();
    await expect(page.getByText('Platforms and stores saved.')).toBeVisible();
  };
  try {
    await page.setViewportSize({ width: 375, height: 740 });
    await page.goto('/admin');
    await page.getByRole('link', { name: 'Platforms & Stores', exact: true }).click();
    await page.getByRole('button', { name: /^Needs Review/ }).click();
    const imported = page.getByRole('table', { name: 'Imported Spellings' }).getByRole('row').filter({ hasText: 'Retro-One' });
    await expect(imported).toContainText(title);
    await imported.getByRole('button', { name: 'Create Entry' }).click();
    await field('Display Name').fill('Retro Console');
    await field('Stable ID').fill('test-retro');
    await field('Aliases, one per line').fill('Retro-One\nFirst Retro');
    await field('Show on Profile').check();
    await field('Profile Field Hint').fill('Friend code');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await previewAndSave();

    await page.goto('/games?q=' + encodeURIComponent(title));
    await expect(page.locator('.game-card').filter({ hasText: title })).toContainText('Retro Console');
    await page.goto('/game-night');
    const store = field('Store or Platform');
    await store.fill('First Retro');
    const listId = await store.getAttribute('list');
    await expect(page.locator('datalist[id="' + listId + '"] option')).toHaveCount(1);
    await expect(page.locator('datalist[id="' + listId + '"] option')).toHaveAttribute('value', 'Retro Console');
    await page.goto('/profile');
    await button('Edit Profile').click();
    await expect(page.getByRole('group', { name: 'Retro Console' }).getByLabel('Username')).toHaveAttribute('placeholder', 'Friend code');

    await page.goto(admin);
    await button('Edit Retro Console').click();
    await field('Display Name').fill('Retrofitted Console');
    await previewAndSave();
    await page.goto('/games/' + id);
    await expect(page.locator('.detail-hero')).toContainText('Retrofitted Console');
    await page.goto(admin);
    await button('Edit Retrofitted Console').click();
    await field('Hide from Pickers').check();
    await field('Show on Profile').uncheck();
    await previewAndSave();
    await page.goto('/profile');
    await button('Edit Profile').click();
    await expect(page.getByRole('group', { name: 'Retrofitted Console' })).toHaveCount(0);
    await page.goto('/game-night');
    await store.fill('First Retro');
    await expect(page.locator('datalist option[value="Retrofitted Console"]')).toHaveCount(0);
    await page.goto(admin);
    await button('Undo Last Change').click();
    await button('Confirm Save').click();
    await expect(page.getByText('Platforms and stores saved.')).toBeVisible();
    expect((await read()).entries.find(entry => entry.id === 'test-retro')).toMatchObject({ showOnProfile: true, hidden: false });

    await button('Edit Retrofitted Console').click();
    await field('Availability Group').fill('Arcade');
    const icon = page.getByRole('combobox', { name: 'Platform Icon', exact: true });
    await icon.selectOption('arcade');
    await expect(page.getByRole('group', { name: 'Platform Availability' }).locator('svg[data-icon="arcade"]')).toBeVisible();
    await previewAndSave();
    await page.goto('/games?q=' + encodeURIComponent(title));
    const card = page.locator('.game-card').filter({ hasText: title });
    await expect(card).toContainText('Arcade');
    await expect(card.locator('svg[data-icon="arcade"]')).toBeVisible();

    await page.goto(admin);
    await button('Edit Retrofitted Console').click();
    await field('Availability Group').fill('PC');
    await expect(icon).toHaveValue('pc');
    await icon.selectOption('windows');
    await button('Preview Changes').click();
    await expect(page.getByRole('region', { name: 'Preview Changes' })).toContainText('the PC icon');
    await button('Confirm Save').click();
    await expect(page.getByText('Platforms and stores saved.')).toBeVisible();
    const updated = await read();
    expect(updated.entries.find(entry => entry.id === 'test-retro')).toMatchObject({ availabilityGroup: 'PC', icon: 'windows' });
    expect(updated.entries.find(entry => entry.id === 'steam')).toMatchObject({
      group: original.entries.find(entry => entry.id === 'steam').group, icon: 'windows',
    });
    await page.goto('/games/' + id);
    await expect(page.locator('.detail-hero svg[data-icon="windows"]')).toBeVisible();

    await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1190, height: 850 });
    await page.goto(admin);
    await button('Edit Retrofitted Console').click();
    await field('Availability Group').fill('Desktop');
    const moveAll = page.getByRole('checkbox', { name: /^Move all \d+ entries from PC to Desktop$/ });
    await expect(moveAll).not.toBeChecked();
    await moveAll.check();
    await moveAll.blur();
    await page.getByRole('group', { name: 'Platform Availability' })
      .screenshot({ path: '/artifacts/platform-availability.png', animations: 'disabled' });
    await button('Preview Changes').click();
    await expect(page.getByRole('region', { name: 'Preview Changes' })).toContainText('entries from PC to Desktop');
    await button('Confirm Save').click();
    await expect(page.getByText('Platforms and stores saved.')).toBeVisible();
    const moved = await read();
    for (const entry of updated.entries.filter(item => item.availabilityGroup === 'PC' && !item.retired)) {
      expect(moved.entries.find(item => item.id === entry.id)).toMatchObject({ availabilityGroup: 'Desktop', icon: 'windows' });
    }
  } finally {
    expect((await page.request.delete('/api/Games/by-id/' + id, { headers })).status()).toBe(204);
    const current = await read();
    if (current.revision !== original.revision) {
      const preview = await page.request.post('/api/platforms/preview', { headers, data: { revision: current.revision, entries: original.entries } });
      expect(preview.status()).toBe(200);
      const save = await page.request.put('/api/platforms', { headers, data: { token: (await preview.json()).token } });
      expect(save.status()).toBe(200);
    }
  }
});

test('platform registry separates scanning labels from importing ownership and keeps PC copies off console cards', async ({ page }) => {
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  await page.goto('/admin?section=imports');
  const titles = ['Mineral Coast', 'Desert Logistics', 'Nocturnal Sky', 'Forest Riders', 'Ice Dance'];
  const file = { name: 'scan.csv', mimeType: 'text/csv', buffer: Buffer.from([
    'Name,Sources,Game Id,Platforms,Time Played',
    titles[0] + ',Xbox,test-pc-source,PC (Windows),7200',
    titles[1] + ',GOG,test-pc-source,PC (Windows),7200',
    titles[2] + ',Epic,test-pc-source,PC (Windows),7200',
    titles[3] + ',Xbox,test-console-source,Microsoft Xbox One,7200',
    titles[4] + ',New Source,test-other-source,PC (Windows),7200',
  ].join('\n')) };
  const search = async title => (await (await page.request.get('/api/catalog', { params: { search: title, hideNoPrice: false } })).json()).items;
  await page.getByLabel('Library CSV').setInputFiles(file);
  await page.getByRole('button', { name: 'Scan Labels Only' }).click();
  await expect(page.getByText('Scanned 5 rows.', { exact: false })).toBeVisible();
  expect(await search(titles[0])).toHaveLength(0);
  const send = async () => page.request.post('/api/Games/playnite', { headers, multipart: { steamId: firstSteamId, file } });
  const ids = [];
  try {
    expect((await (await send()).json()).imported).toBe(5);
    for (const title of titles) ids.push((await search(title))[0].id);
    expect((await (await send()).json()).imported).toBe(5);
    for (const [index, title] of titles.entries()) {
      const results = await search(title);
      expect(results).toMatchObject([{ id: ids[index], ownerCount: 1 }]);
      const details = await (await page.request.get('/api/Games/by-id/' + ids[index])).json();
      expect(details).toMatchObject({ totalPlaytimeMinutes: 120, ownerCount: 1 });
      await page.goto('/games?q=' + encodeURIComponent(title));
      const card = page.locator('.game-card').filter({ hasText: title });
      const label = index === 3 ? 'Xbox' : 'PC';
      await expect(card.getByText(label, { exact: true })).toBeVisible();
      await expect(card).not.toContainText('PC (Windows)');
      await card.getByRole('link').first().click();
      await expect(page.locator('.detail-hero').getByText(label, { exact: true })).toBeVisible();
      await expect(page.locator('dd').getByText(index === 3 ? 'Xbox One' : 'Windows', { exact: true }).or(
        page.locator('dd').filter({ hasText: index === 3 ? /^Xbox One$/ : /^Windows$/ }))).toHaveCount(1);
      await expect(page.getByRole('heading', { name: 'Storefronts' })).toHaveCount(0);
    }
  } finally {
    for (const id of ids) await page.request.delete('/api/Games/by-id/' + id, { headers });
  }
});

test('platform registry shows an empty list separately from a failed request and retries', async ({ page }) => {
  await signIn(page, 'admin');
  await page.route('**/api/platforms/admin', route => route.fulfill({ json: { revision: 8, entries: [], labels: [], canUndo: false } }));
  await page.route('**/api/platforms/admin', route => route.fulfill({ status: 503, contentType: 'text/plain', body: 'Registry offline' }), { times: 1 });
  await page.goto('/admin?section=platforms');
  await expect(page.getByRole('alert')).toContainText('Registry offline');
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByText('No platforms or stores are configured.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Steam', exact: true })).toHaveCount(0);
});
