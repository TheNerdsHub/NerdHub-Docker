import { test, expect } from '@playwright/test';
import { app, restrictNetwork, signIn } from './support.mjs';

const directory = '/api/profile/connections/directory';
const button = (root, name) => root.getByRole('button', { name, exact: true });
async function expectClaimed(page, names) {
  for (const name of names) {
    const row = page.getByRole('row').filter({ has: button(page, 'Edit ' + name) });
    await expect(row.getByText('Claimed', { exact: true })).toBeVisible();
    await expect(button(row, 'Link Profile for ' + name)).toHaveCount(0);
  }
}
const shot = (element, name) => element.screenshot({ path: '/artifacts/' + name + '.png', animations: 'disabled' });
async function get(page, path) {
  const response = await page.request.get(path);
  await expect(response).toBeOK();
  return response.json();
}

async function accounts(page) {
  await restrictNetwork(page.context());
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  return {
    add: async data => {
      await expect(await page.request.post('/api/Games/add-or-update-user-mapping', { data, headers })).toBeOK();
    },
    alt: async (id, primarySteamId) => {
      await expect(await page.request.put('/api/Games/accounts/' + id + '/primary', {
        data: { primarySteamId }, headers,
      })).toBeOK();
    },
    dialog: page.getByRole('dialog', { name: 'Link Profiles' }),
  };
}

test('one admin links an Authentik member before first sign-in by choosing a Steam alt', async ({ browser, page }) => {
  const primary = '76561198000000401';
  const first = '76561198000000402';
  const second = '76561198000000403';
  const third = '76561198000000404';
  const discordId = '100000000000000401';
  const { add, alt, dialog } = await accounts(page);
  await add({ steamId: primary, username: 'ForestFox', discordId });
  await add({ steamId: first, username: 'MossOtter', nickname: 'Ember Fox' });
  await add({ steamId: second, username: 'NightPine' });
  await alt(first, primary);
  await alt(second, primary);
  const roster = await get(page, directory);
  const ember = roster.members.find(member => member.login === 'fixture-ember');
  expect(ember).toMatchObject({ revision: 0, links: [] });
  await page.goto('/admin?section=accounts');
  await button(page, 'Link Profile for Ember Fox').click();
  await expect(dialog).toContainText('Authentik group');
  await expect(dialog.getByLabel('Existing Account')).toHaveValue('steam:' + primary);
  await expect(dialog.getByLabel('Sign-in Profile')).toHaveValue(ember.memberId);
  await expect(dialog).toContainText('Suggested by name');
  await expect(dialog).toContainText('Steam alt · Ember Fox (MossOtter)');
  await expect(dialog).toContainText('Steam alt · NightPine');
  await expect(dialog.getByRole('checkbox', { name: 'Steam' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Discord' })).toBeChecked();
  await shot(dialog, 'link-profiles');
  await button(dialog, 'Review Links').click();
  await expect(dialog).toContainText('ForestFox → Ember Fox (fixture-ember)');
  for (const id of [primary, first, second, discordId]) await expect(dialog).toContainText(id);
  await expect(dialog.getByRole('heading', { name: 'Review Links (1)' })).toBeVisible();
  expect((await get(page, directory)).members.find(person => person.login === ember.login).links).toEqual([]);
  await button(dialog, 'Save Links').click();
  await expect(dialog.getByRole('status')).toHaveText('Linked 1 profile.');
  await button(dialog, 'Close').click();

  await expectClaimed(page, ['ForestFox', 'Ember Fox', 'NightPine']);
  await page.reload();
  await expectClaimed(page, ['ForestFox', 'Ember Fox', 'NightPine']);
  const context = await browser.newContext({ baseURL: app, ignoreHTTPSErrors: true });
  try {
    await restrictNetwork(context);
    const member = await context.newPage();
    await signIn(member, 'ember');
    const profile = () => get(member, '/api/profile');
    expect(await profile()).toMatchObject({
      id: ember.memberId, connections: { claimMismatch: false, lastActions: { steam: 'assign', discord: 'assign' } },
      accounts: { steamId: primary, discordId, steamAccounts: [{ steamId: primary }, { steamId: first }, { steamId: second }] },
    });
    expect(await get(member, '/api/Games/submissions')).toMatchObject({ linked: true, owner: 'ForestFox' });
    expect((await get(member, '/api/wishlist-deals/alerts')).settings.discordDm).toBe(false);
    expect((await member.request.get(directory)).status()).toBe(403);
    expect(JSON.stringify(await get(member, '/api/profile/members'))).not.toContain(ember.memberId);
    await member.goto('/profile');
    const links = member.getByRole('region', { name: 'Linked Accounts' });
    for (const name of ['ForestFox', 'MossOtter', 'NightPine', discordId])
      await expect(links.getByRole('link', { name, exact: true })).toBeVisible();
    await shot(links, 'member-linked-alts');

    // Adding an alt pauses both links until an admin checks the new family.
    await add({ steamId: third, username: 'SnowBirch' });
    await page.reload();
    await button(page, 'Link SnowBirch as Alt').click();
    const change = page.getByRole('dialog', { name: 'Link Steam Alt', exact: true });
    await expect(change).toContainText('Existing profile links for this group will pause');
    await change.getByLabel('Primary Account').selectOption(primary);
    await shot(change, 'link-steam-alt');
    await button(change, 'Link as Alt').click();
    await button(page, 'Check Profile Links').click();
    expect((await profile()).accounts).toBeUndefined();
    expect((await get(member, '/api/Games/submissions')).linked).toBe(false);
    await expect(dialog.getByLabel('Existing Account')).toHaveValue('steam:' + primary);
    await expect(dialog.getByLabel('Sign-in Profile')).toBeDisabled();
    await expect(dialog).toContainText('Reconfirm the affected links together.');
    for (const name of ['Steam', 'Discord']) {
      const input = dialog.getByRole('checkbox', { name });
      await expect(input).toBeChecked();
      await expect(input).toBeDisabled();
    }
    await button(dialog, 'Review Links').click();
    await expect(dialog).toContainText(third);
    await button(dialog, 'Save Links').click();
    await expect(dialog.getByRole('status')).toHaveText('Linked 1 profile.');
    expect((await profile()).accounts.steamAccounts.map(row => row.steamId)).toEqual([primary, first, second, third]);
    await button(dialog, 'Close').click();
    await expectClaimed(page, ['ForestFox', 'Ember Fox', 'NightPine', 'SnowBirch']);

    // After removal the shortcut must reopen the original primary, not the detached alt.
    await button(page, 'Unlink SnowBirch').click();
    const remove = page.getByRole('dialog', { name: 'Unlink Steam Alt' });
    await expect(remove).toContainText('Existing profile links for this group will pause');
    await button(remove, 'Unlink Alt').click();
    await button(page, 'Check Profile Links').click();
    await expect(dialog.getByLabel('Existing Account')).toHaveValue('steam:' + primary);
    await expect(dialog).toContainText('Reconfirm the affected links together.');
    await button(dialog, 'Review Links').click();
    await expect(dialog).not.toContainText(third);
    await expect(dialog).toContainText(discordId);
    await button(dialog, 'Save Links').click();
    await expect(dialog.getByRole('status')).toHaveText('Linked 1 profile.');
    expect((await profile()).accounts.steamAccounts.map(row => row.steamId)).toEqual([primary, first, second]);
    await button(dialog, 'Close').click();
    await expectClaimed(page, ['ForestFox', 'Ember Fox', 'NightPine']);
    await expect(button(page, 'Link Profile for SnowBirch')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('on mobile, admins can review, edit and batch-link Steam-only and Discord-only accounts', async ({ page }) => {
  const { add, dialog } = await accounts(page);
  const steamId = '76561198000000412';
  const discordId = '100000000000000411';
  await add({ discordId, username: 'Juno Ray' });
  await add({ steamId, username: 'Kite Owl' });
  await page.setViewportSize({ width: 375, height: 780 });
  await page.goto('/admin?section=accounts');
  await button(page, 'Link Profiles').click();
  await button(dialog, 'Review Suggestions (2)').click();
  await expect(dialog).toContainText('Juno Ray → Juno Ray (fixture-juno)');
  await expect(dialog).toContainText('Kite Owl → Kite Owl (fixture-kite)');
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await button(dialog, 'Edit link for fixture-juno').click();
  await expect(dialog.getByLabel('Existing Account')).toHaveValue('discord:' + discordId);
  await expect(dialog.getByRole('checkbox', { name: 'Discord' })).toBeChecked();
  await expect(dialog.getByRole('checkbox', { name: 'Steam' })).toHaveCount(0);
  await dialog.getByLabel('Find a Profile').fill('Juno');
  await dialog.getByLabel('Sign-in Profile').selectOption({ label: 'Juno Ray (fixture-juno)' });
  await button(dialog, 'Add Another').click();
  await expect(dialog).toContainText('Ready for review (2)');
  await button(dialog, 'Review Links').click();
  await expect(dialog.getByRole('heading', { name: 'Review Links (2)' })).toBeVisible();
  await page.setViewportSize({ width: 1200, height: 850 });
  await shot(dialog, 'review-profile-assignments');
  await page.setViewportSize({ width: 375, height: 780 });
  await button(dialog, 'Save Links').click();
  await expect(dialog.getByRole('status')).toHaveText('Linked 2 profiles.');
  await button(dialog, 'Close').click();
  await expectClaimed(page, ['Juno Ray', 'Kite Owl']);
  const roster = await get(page, directory);
  const links = name => roster.members.find(person => person.login === name).links;
  expect(links('fixture-juno')).toMatchObject([{ accountId: discordId, provider: 'discord' }]);
  expect(links('fixture-kite')).toMatchObject([{ accountId: steamId, provider: 'steam' }]);

  await button(page, 'Review Profile Links').click();
  const review = page.getByRole('dialog', { name: 'Review Profile Links' });
  await button(review.getByRole('region', { name: 'fixture-juno', exact: true }), 'Revoke Discord').click();
  await review.getByRole('checkbox').check();
  await button(review, 'Revoke Link').click();
  await expect(review.getByRole('status')).toContainText('link revoked');
  await button(review, 'Close').click();
  await expect(button(page, 'Link Profile for Juno Ray')).toBeVisible();
  await expectClaimed(page, ['Kite Owl']);
});

test('a solo admin can link their own account only after reviewing a newly attached alt', async ({ page }) => {
  const { add, dialog } = await accounts(page);
  const primary = '76561198000000421';
  const extra = '76561198000000422';
  await add({ steamId: primary, username: 'CloudHarbor' });
  await add({ steamId: extra, username: 'NorthRiver', nickname: 'RiverMoon' });
  const self = (await get(page, directory)).members.find(member => member.isSelf);
  await page.goto('/admin?section=accounts');
  await button(page, 'Link Profile for CloudHarbor').click();
  const signInProfile = dialog.getByLabel('Sign-in Profile');
  const existing = dialog.getByLabel('Existing Account');
  await expect(signInProfile.locator('option[value="' + self.memberId + '"]')).toContainText('(you)');
  await signInProfile.selectOption(self.memberId);
  await button(dialog, 'Review Links').click();
  await expect(dialog).not.toContainText(extra);
  // Someone edits the group while the preview is open. Save must not silently include the extra account.
  const secondTab = await page.context().newPage();
  await secondTab.goto('/admin?section=accounts');
  await button(secondTab, 'Link RiverMoon as Alt').click();
  const link = secondTab.getByRole('dialog', { name: 'Link Steam Alt' });
  const choices = link.getByLabel('Primary Account');
  await expect(choices.locator('option[value="' + extra + '"]')).toHaveCount(0);
  await choices.selectOption(primary);
  await button(link, 'Link as Alt').click();
  await expect(secondTab.getByRole('status').filter({ hasText: 'Linked RiverMoon as an alt of CloudHarbor.' })).toBeVisible();
  await secondTab.close();
  await button(dialog, 'Save Links').click();
  await expect(dialog.getByRole('alert')).toContainText('The mapped accounts changed');
  await expect(button(dialog, 'Save Links')).toBeDisabled();
  expect((await get(page, '/api/profile')).accounts).toBeUndefined();
  await button(dialog, 'Refresh').click();
  await dialog.getByLabel('Find an Account').fill('RiverMoon');
  await expect(existing.locator('option')).toHaveCount(2);
  await existing.selectOption('steam:' + primary);
  await signInProfile.selectOption(self.memberId);
  await expect(dialog.getByRole('checkbox', { name: 'Discord' })).toHaveCount(0);
  await button(dialog, 'Review Links').click();
  await expect(dialog).toContainText('RiverMoon (NorthRiver)');
  await expect(dialog).toContainText(extra);
  await button(dialog, 'Save Links').click();
  await expect(dialog.getByRole('status')).toHaveText('Linked 1 profile.');
  const profile = await get(page, '/api/profile');
  expect(profile.accounts.steamAccounts.map(row => row.steamId)).toEqual([primary, extra]);
  expect(profile.connections.lastActions.steam).toBe('assign');
  await button(dialog, 'Close').click();
  await page.goto('/profile');
  await button(page, 'Disconnect Steam').click();
  await button(page, 'Confirm Disconnect').click();
  await expect(button(page, 'Connect Steam')).toBeVisible();
});
