import { expect, test } from '@playwright/test';
import { restrictNetwork, signIn } from './support.mjs';

const games = '/api/Games';
const byId = id => games + '/by-id/' + id;

test('mods require individual review and Party Play changes only the base edition', async ({ page, context }) => {
  await restrictNetwork(context);
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const read = async path => {
    const response = await page.request.get(path);
    await expect(response).toBeOK();
    return response.json();
  };
  const save = async (path, data) => {
    await expect(await page.request.post(path, { headers, data })).toBeOK();
  };
  const ids = [];
  const create = async Name => {
    const response = await page.request.post(games + '/manual', { headers, multipart: { Name, Platform: 'PC' } });
    await expect(response).toBeOK();
    const game = await response.json();
    ids.push(game.id);
    return game;
  };
  try {
    const base = await create('Polar Passage');
    const mod = await create('Ice Station (A Mod for Polar Passage)');
    const native = { minPlayers: 2, maxPlayers: 4, singleCopy: true, connection: 'local',
      additionalModes: [{ minPlayers: 2, maxPlayers: 5, connection: 'online', singleCopy: false }] };
    await save(byId(base.id) + '/party-play', { expectedRevision: base.editRevision, partyPlay: native });
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/admin?section=games&tool=duplicates');
    const panel = page.locator('#merge-suggestions');
    const row = panel.getByRole('listitem').filter({ hasText: mod.name });
    await panel.getByRole('checkbox', { name: /Mods Only/ }).check();
    await expect(row).toContainText('Possible match based on the title alone');
    await expect(row.getByRole('checkbox')).toHaveCount(0);
    await expect(row.locator('a[href="/games/' + base.id + '"]')).toBeVisible();
    await expect(row.locator('a[href="/games/' + mod.id + '"]')).toBeVisible();
    await row.getByRole('button', { name: 'Configure Party Play' }).click();
    const settings = page.getByRole('dialog', { name: 'Base Game Party Play' });
    await expect(settings.getByLabel('Mod Name')).toHaveValue(mod.name);
    await expect(settings.getByLabel('Mod Minimum')).toHaveValue('');
    await expect(settings.getByLabel('Mod Maximum')).toHaveValue('');
    await expect(settings).toContainText('Native multiplayer settings will stay unchanged');
    await settings.getByLabel('Mod Minimum').fill('3');
    await settings.getByLabel('Mod Maximum').fill('8');
    await settings.getByRole('button', { name: 'Save Party Settings' }).click();
    await expect(settings).not.toBeVisible();
    const saved = await read(byId(base.id));
    expect(saved.partyPlay).toMatchObject({ ...native, mod: {
      name: mod.name, minPlayers: 3, maxPlayers: 8, connection: 'online', singleCopy: false,
    } });
    expect((await read(byId(mod.id))).id).toBe(mod.id);
    await expect(row).toContainText('matches the base game’s Party Play settings');

    const preview = page.getByRole('dialog', { name: 'Review Merge' });
    await row.getByRole('button', { name: 'Review Merge' }).click();
    await expect(preview.getByRole('heading', { name: base.name })).toBeVisible();
    await preview.getByRole('button', { name: 'Cancel' }).click();
    expect((await read(byId(mod.id))).id).toBe(mod.id);
    await row.getByRole('button', { name: 'Review Merge' }).click();
    await preview.getByRole('button', { name: 'Confirm Merge' }).click();
    try {
      const confirmation = panel.locator('.actions').filter({ hasText: 'Party Play settings are unchanged' });
      await expect(confirmation).toBeVisible();
      expect(await read(byId(mod.id))).toMatchObject({ id: base.id, partyPlay: saved.partyPlay });
      await expect(row).toHaveCount(0);
      await confirmation.getByRole('button', { name: 'Configure Party Play' }).click();
      await expect(settings).toContainText('This edition already has a mod');
      await expect(settings.getByLabel('Mod Maximum')).toHaveValue('8');
      await settings.getByRole('button', { name: 'Cancel' }).click();
    } finally {
      const history = await read(games + '/merge-history');
      const merge = history.items.find(entry => entry.source === mod.name && entry.target === base.name && entry.canUndo);
      if (merge) await save(games + '/undo-merge', { expectedRevision: history.revision, revision: merge.revision });
    }
    await page.reload();
    await panel.getByRole('checkbox', { name: /Mods Only/ }).check();
    await row.getByRole('button', { name: 'Keep Separate' }).click();
    await expect(row).toHaveCount(0);
    await page.reload();
    await expect(panel.getByRole('checkbox', { name: /Mods Only/ })).toBeVisible();
    await expect(row).toHaveCount(0);
    expect((await read(byId(mod.id))).id).toBe(mod.id);
    expect((await read(byId(base.id))).partyPlay).toEqual(saved.partyPlay);
  } finally {
    for (const id of ids.reverse()) await expect(await page.request.delete(byId(id), { headers })).toBeOK();
  }
});
