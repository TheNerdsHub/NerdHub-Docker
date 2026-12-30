import { test, expect } from '@playwright/test';
import { app, firstDiscordId, firstSteamId, restrictNetwork, signIn } from './support.mjs';

async function signedIn(browser, role) {
  const context = await browser.newContext({ baseURL: app, ignoreHTTPSErrors: true, viewport: { width: 375, height: 740 } });
  await restrictNetwork(context);
  const page = await context.newPage();
  const token = await signIn(page, role);
  await page.goto('/profile');
  await expect(page.getByRole('button', { name: 'Edit Profile' })).toBeVisible();
  return { context, page, token };
}

test('members can preview, find, and withdraw a shared handle', async ({ browser }) => {
  const { context, page, token } = await signedIn(browser, 'member');
  const { context: second, page: viewer } = await signedIn(browser, 'admin');
  const profile = async () => (await page.request.get('/api/profile')).json();
  const original = await profile();
  const edit = page.getByRole('button', { name: 'Edit Profile' });
  const save = page.getByRole('button', { name: 'Save', exact: true });
  const steam = page.getByRole('group', { name: 'Steam' });
  const preview = page.getByRole('region', { name: 'Member Preview' });
  const directory = viewer.getByRole('dialog', { name: 'Find Members' });
  try {
    await edit.click();
    await page.getByLabel('Display Name').fill('Shared fixture');
    await steam.getByLabel('Username').fill('Shared handle');
    await steam.getByLabel('Profile URL').fill('https://example.org/share');
    const riot = page.getByRole('group', { name: 'Riot', exact: true });
    await riot.getByLabel('Username').fill('Player One#NA1');
    await page.getByRole('group', { name: 'Ubisoft Connect' }).getByLabel('Username').fill('PrivateUbi');
    await page.getByRole('group', { name: 'Discord' }).getByLabel('Username').fill('Secret handle');
    const share = steam.getByRole('checkbox', { name: 'Share with signed-in members' });
    await expect(share).not.toBeChecked();
    await expect(preview).toContainText('stay out of member search');
    await share.check();
    await riot.getByRole('checkbox').check();
    await expect(preview).toContainText('Shared fixture');
    await expect(preview).toContainText('Shared handle');
    await expect(preview).toContainText('Player One#NA1');
    await expect(preview.locator('svg[data-icon="riot"]')).toBeVisible();
    await expect(preview).not.toContainText(/Secret handle|PrivateUbi/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(2);
    await save.click();
    await expect(edit).toBeVisible();

    const names = page.locator('.identity .names');
    await expect(names.getByRole('heading')).toHaveText('Shared fixture');
    await expect(names.getByText('fixture-member', { exact: true })).toBeVisible();
    expect(await names.evaluate(row => {
      const [display, username] = row.children;
      return parseFloat(getComputedStyle(display).fontSize) > parseFloat(getComputedStyle(username).fontSize);
    })).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThan(2);

    await viewer.getByRole('button', { name: 'Find Members' }).click();
    await expect(directory).toBeVisible();
    await directory.getByRole('searchbox').fill('SHARED FIXTURE');
    const search = directory.getByRole('button', { name: 'Search' });
    await search.click();
    await directory.getByText('Shared fixture', { exact: true }).click();
    await expect(directory.getByText('Shared handle')).toBeVisible();
    await expect(directory.getByRole('button', { name: 'Copy Steam Handle' })).toBeVisible();
    await expect(directory.getByRole('link', { name: 'Open Steam Profile' })).toHaveAttribute('href', 'https://example.org/share');
    await expect(directory.getByText('Player One#NA1')).toBeVisible();
    await expect(directory.locator('svg[data-icon="riot"]')).toBeVisible();
    await expect(directory).not.toContainText(/Secret handle|PrivateUbi|member@example.test|fixture-member/);
    expect(await directory.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThan(2);

    await edit.click();
    await expect(share).toBeChecked();
    await page.getByRole('button', { name: 'Make All Private' }).click();
    await save.click();
    await expect(edit).toBeVisible();
    await search.click();
    await expect(directory.getByText('No shared profiles found.')).toBeVisible();
    await directory.getByRole('button', { name: 'Close' }).click();
    await expect(viewer.getByRole('button', { name: 'Find Members' })).toBeFocused();
  } finally {
    const restored = await page.request.put('/api/profile', {
      headers: { 'X-CSRF-TOKEN': token },
      data: { revision: (await profile()).revision, displayName: original.displayName, platforms: original.platforms },
    });
    await context.close();
    await second.close();
    expect(restored.ok()).toBe(true);
  }
});

test('an administrator approves a member’s Steam and Discord links without a code', async ({ browser }) => {
  await reviewLinks(browser, 'member');
});

test('one administrator can request and approve their own links in a single sign-in', async ({ browser }) => {
  await reviewLinks(browser, 'admin');
});

async function reviewLinks(browser, role) {
  const { context, page, token } = await signedIn(browser, role);
  const { context: second, page: reviewer } = role === 'admin'
    ? { context, page: await context.newPage() }
    : await signedIn(browser, 'admin');
  const accounts = page.getByRole('region', { name: 'Linked Accounts' });
  const button = (root, name) => root.getByRole('button', { name, exact: true });
  const review = reviewer.getByRole('dialog', { name: 'Review Profile Links' });
  const login = 'fixture-' + role;
  const member = review.getByRole('region', { name: login, exact: true });
  try {
    if (role === 'admin') {
      await expect(accounts.getByRole('link', { name: 'Admin → Accounts' })).toHaveAttribute('href', '/admin?section=accounts');
      await expect(accounts).toContainText('Link Profiles');
    } else {
      await expect(accounts).toContainText('An administrator can link your existing accounts for you.');
    }
    await reviewer.goto('/admin?section=accounts');
    for (const [provider, id] of [['Steam', firstSteamId], ['Discord', firstDiscordId]]) {
      await button(accounts, 'Connect ' + provider).click();
      const input = accounts.getByLabel(provider + ' ID');
      if (role === 'member' && provider === 'Steam') await expect(input).toHaveValue(id);
      const request = button(accounts, 'Request ' + provider + ' Link');
      await input.fill('invalid');
      await expect(request).toBeDisabled();
      await input.fill(id);
      await request.click();
      await expect(accounts.getByRole('status')).toHaveText('Awaiting approval · ' + id);
      await expect(accounts.locator('code')).toHaveCount(0);
      await expect(accounts.locator('a[href$="' + id + '"]')).toHaveCount(0);
      if (role === 'member' && provider === 'Steam') {
        await button(accounts, 'Cancel Steam Request').click();
        await button(accounts, 'Connect Steam').click();
        await request.click();
        await expect(accounts.getByRole('status')).toHaveText('Awaiting approval · ' + id);
      }

      await button(reviewer, 'Review Profile Links').click();
      await expect(member).toContainText(id);
      await button(member, 'Review ' + provider).click();
      await expect(review.getByRole('textbox')).toHaveCount(0);
      const approve = button(review, 'Approve Link');
      await expect(approve).toBeDisabled();
      await review.getByRole('checkbox', { name: 'I checked the member and linked accounts.' }).check();
      await approve.click();
      await expect(review.getByRole('status')).toContainText('link approved for ' + login);
      await member.getByText('Recent History').click();
      await expect(member).toContainText('fixture-admin');
      await button(review, 'Close').click();
      await button(accounts, 'Refresh Links').click();
      await expect(accounts.locator('a[href$="' + id + '"]')).toBeVisible();
      if (provider === 'Discord') {
        await expect(accounts).toContainText('Linked · ' + id);
        await expect(accounts.getByRole('link', { name: 'Manage Discord DMs for price alerts' }))
          .toHaveAttribute('href', '/wishlists?view=alerts');
      }

      const confirm = page.getByRole('dialog', { name: 'Disconnect ' + provider + '?' });
      await button(accounts, 'Disconnect ' + provider).click();
      await expect(confirm).toContainText('Game Night');
      if (provider === 'Discord') await expect(confirm).toContainText('Discord price alerts will stop');
      else await expect(confirm).not.toContainText('Discord price alerts');
      await button(confirm, 'Cancel').click();
      await button(accounts, 'Disconnect ' + provider).click();
      await button(confirm, 'Confirm Disconnect').click();
      await expect(button(accounts, 'Connect ' + provider)).toBeVisible();
      await expect(accounts.locator('a[href$="' + id + '"]')).toHaveCount(0);
    }
  } finally {
    // Restore the requester's links if a browser assertion failed part way through.
    const { sessionId } = await (await page.request.get('/api/session')).json();
    const { connections } = await (await page.request.get('/api/profile')).json();
    for (const link of connections.links) {
      await page.request.post('/api/profile/connections', {
        headers: { 'X-CSRF-TOKEN': token }, data: {
          sessionId, revision: connections.revision++, provider: link.provider,
          accountId: link.accountId, action: link.verifiedAt ? 'disconnect' : 'cancel', confirmed: true,
        },
      });
    }
    await context.close();
    if (second !== context) await second.close();
  }
}

for (const action of ['make all private and reselect Steam', 'uncheck sharing', 'clear the handle', 'edit the URL']) {
  test(`a disabled Discord field stays private after the member chooses to ${action}`, async ({ browser }) => {
    const { context, page, token } = await signedIn(browser, 'member');
    const { context: second, page: reviewer, token: adminToken } = await signedIn(browser, 'admin');
    const profile = async () => (await page.request.get('/api/profile')).json();
    const original = await profile();
    const save = async (displayName, platforms) => {
      const response = await page.request.put('/api/profile', {
        headers: { 'X-CSRF-TOKEN': token }, data: { revision: (await profile()).revision, displayName, platforms },
      });
      await expect(response).toBeOK();
    };
    const registry = async () => (await reviewer.request.get('/api/platforms')).json();
    const configure = async change => {
      const headers = { 'X-CSRF-TOKEN': adminToken };
      const preview = await reviewer.request.post('/api/platforms/preview', {
        headers, data: { revision: (await registry()).revision, ...change },
      });
      await expect(preview).toBeOK();
      await expect(await reviewer.request.put('/api/platforms', {
        headers, data: { token: (await preview.json()).token },
      })).toBeOK();
    };
    const shared = async () => {
      const result = await reviewer.request.get('/api/profile/members', { params: { name: 'Hidden handle fixture' } });
      return (await result.json()).members[0].platforms;
    };
    let restore = false;
    try {
      await save('Hidden handle fixture', {
        steam: { username: 'Public', shared: true }, discord: { username: 'Withdraw this', shared: true },
      });
      expect((await shared()).discord.username).toBe('Withdraw this');
      const edit = page.getByRole('button', { name: 'Edit Profile' });
      const discord = page.getByRole('group', { name: 'Discord' });
      if (action !== 'make all private and reselect Steam') {
        await page.reload();
        await edit.click();
        await expect(discord.getByRole('checkbox')).toBeChecked();
        if (action === 'uncheck sharing') await discord.getByRole('checkbox').uncheck();
        if (action === 'clear the handle') await discord.getByLabel('Username').fill('');
        if (action === 'edit the URL') await discord.getByLabel('Profile URL').fill('unfinished');
      }
      const entries = (await registry()).entries.map(entry => entry.id === 'discord' ? { ...entry, showOnProfile: false } : entry);
      await configure({ entries });
      restore = true;
      expect((await shared()).discord).toBeUndefined();
      if (action === 'make all private and reselect Steam') {
        await page.reload();
        await edit.click();
        await page.getByRole('button', { name: 'Make All Private' }).click();
        await page.getByRole('group', { name: 'Steam' }).getByRole('checkbox').check();
      } else {
        await page.evaluate(() => window.dispatchEvent(new Event('focus')));
        await expect(page.getByText('Platform settings changed.', { exact: false })).toBeVisible();
      }
      await expect(discord).toHaveCount(0);
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(edit).toBeVisible();
      await configure({ undo: true });
      restore = false;
      expect(Object.keys(await shared())).toEqual(['steam']);
      const kept = (await profile()).platforms.discord;
      expect(kept.username).toBe('Withdraw this');
      expect(kept.url).toBeFalsy();
      expect(kept.shared).toBeFalsy();
    } finally {
      if (restore) await configure({ undo: true });
      await save(original.displayName, original.platforms);
      await context.close();
      await second.close();
    }
  });
}
