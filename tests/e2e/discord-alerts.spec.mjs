import { test, expect } from '@playwright/test';
import { app, botToken, client, firstDiscordId, restrictNetwork, signIn } from './support.mjs';

const path = '/api/wishlist-deals/alerts';
const connections = '/api/profile/connections';
const targets = [{ appId: 200, name: 'Fixture Alpha', amount: 2000 }];

// This consumer uses the fixture API credential. It never contacts Discord.
test('Discord DMs require a verified link, respect opt-out and only deliver fresh matches to the bot once', async ({ page, browser, browserName }) => {
  await restrictNetwork(page.context());
  const admin = await browser.newContext({ baseURL: app, ignoreHTTPSErrors: true });
  await restrictNetwork(admin);
  const reviewer = await admin.newPage();
  const bot = await client(app, botToken);
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'member') };
  const adminHeaders = { 'X-CSRF-TOKEN': await signIn(reviewer, 'admin') };
  const sessionId = (await (await page.request.get('/api/session')).json()).sessionId;
  const reviewerId = (await (await reviewer.request.get('/api/session')).json()).sessionId;
  const account = { provider: 'discord', accountId: firstDiscordId };
  const profile = async () => (await (await page.request.get('/api/profile')).json()).connections;
  const read = async () => (await page.request.get(path)).json();
  const save = async (changes, status = 200) => {
    const previous = (await read()).settings;
    const response = await page.request.put(path, { headers, data: { ...previous, ...changes } });
    expect(response.status(), await response.text()).toBe(status);
    if (status === 200) return response.json();
  };
  const link = async action => {
    const { revision } = await profile();
    const response = await page.request.post(connections, {
      headers, data: { ...account, sessionId, revision, action, confirmed: true },
    });
    expect(response.status(), await response.text()).toBe(204);
  };
  const claim = () => bot.post(path + '/discord/claim');
  const complete = async (message, outcome, status = 204) => {
    const response = await bot.post(path + '/discord/complete', { data: { token: message.token, outcome } });
    expect(response.status(), await response.text()).toBe(status);
  };
  const original = await read();
  let connected = false;
  try {
    expect(original.settings.discordDm).toBe(false);
    await save({ enabled: true, discordDm: true, targets }, 409);
    await save({ discordId: firstDiscordId }, 400);
    await save({ enabled: false, targets, quietFrom: null, quietUntil: null });
    await page.setViewportSize({ width: 320, height: 720 });
    await page.goto('/wishlists?view=alerts');
    const enabled = page.getByLabel('Enable Price Alerts');
    const dm = page.getByLabel('Send Discord DMs');
    const apply = page.getByRole('button', { name: 'Save Preferences' });
    await enabled.check();
    await expect(dm).toBeDisabled();
    await expect(page.getByRole('link', { name: 'Verify your Discord account in Profile' })).toHaveAttribute('href', '/profile');
    await link('request');
    const pending = await profile();
    await save({ enabled: true, discordDm: true, discordLinkRevision: pending.revision }, 409);
    const row = (await (await reviewer.request.get(connections + '/review')).json()).find(record => record.login === 'fixture-member');
    const group = row.links.find(item => item.provider === 'discord').group;
    const code = pending.links.find(item => item.provider === 'discord').code;
    const approved = await reviewer.request.post(connections + '/review', {
      headers: adminHeaders, data: { ...account, sessionId: reviewerId, action: 'approve', confirmed: true,
        memberId: row.memberId, revision: row.revision, group, code },
    });
    expect(approved.status(), await approved.text()).toBe(204);
    connected = true;
    await save({ enabled: true, discordDm: true, discordLinkRevision: pending.revision }, 409);
    await page.reload();
    await expect(dm).not.toBeChecked();
    await expect(dm).toBeDisabled();
    await enabled.check();
    await dm.check();
    await expect(page.getByText(/ending in 0001/)).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: '/artifacts/' + browserName + '-dm-opt-in.png', animations: 'disabled' });
    await apply.click();
    await expect(page.getByText(/waiting for delivery/)).toBeVisible();
    const first = await read();
    expect(first.settings.discordDm).toBe(true);
    expect(JSON.stringify(first)).not.toContain(firstDiscordId);
    // A prior price refresh can replace the seeded observation.
    const deals = await (await page.request.get('/api/wishlist-deals?search=Fixture%20Alpha')).json();
    const offer = deals.items.find(item => item.appId === 200).offers.find(row => row.compatible && row.fresh).offer;
    expect(offer.store).toBe('Steam');
    const amount = offer.price.final;
    expect(amount).toBeGreaterThan(0);
    expect(amount).toBeLessThanOrEqual(targets[0].amount);
    expect(first.inbox[0]).toMatchObject({ appId: 200, amount, store: 'Steam', currency: 'USD' });
    const attempts = await Promise.all([claim(), claim()]);
    expect(attempts.map(res => res.status()).sort()).toEqual([200, 204]);
    const message = await attempts.find(res => res.status() === 200).json();
    expect(message).toEqual({
      token: expect.stringMatching(/^[a-f0-9]{32}$/), nonce: expect.stringMatching(/^[a-f0-9]{24}$/),
      discordId: firstDiscordId,
      alerts: [{ appId: 200, name: 'Fixture Alpha', store: 'Steam', amount, country: 'us', currency: 'USD', expiry: null }],
    });
    await complete(message, 'sent');
    await complete(message, 'sent', 409);
    const after = await save({});
    expect(after.discord.lastSentAt).toBeTruthy();
    expect(after.inbox).toEqual(first.inbox);
    expect((await claim()).status()).toBe(204);

    // Recreate a target to trigger a genuinely new event for the fixture.
    const again = async () => {
      await save({ targets: [] });
      await save({ targets });
    };
    await again();
    await page.reload();
    await expect(dm).toBeChecked();
    await dm.uncheck();
    await apply.click();
    await expect.poll(async () => (await read()).settings.discordDm).toBe(false);
    expect((await claim()).status()).toBe(204);
    await save({ discordDm: true });
    expect((await claim()).status()).toBe(204); // No replay of old website alerts.
    await again();
    const retry = await (await claim()).json();
    await complete(retry, 'retry');
    expect((await claim()).status()).toBe(204);
    expect((await read()).discord.status).toBe('retrying');
    await save({ discordDm: false });
    await save({ discordDm: true });
    await again();
    await complete(await (await claim()).json(), 'blocked');
    await page.reload();
    await expect(dm).not.toBeChecked();
    await expect(page.getByText(/Discord couldn’t deliver/)).toBeVisible();
    expect((await read()).settings.enabled).toBe(true);

    await save({ discordDm: true });
    await again();
    await link('disconnect');
    connected = false;
    expect((await claim()).status()).toBe(204);
    expect((await read()).settings.discordDm).toBe(false);
    expect((await read()).inbox.length).toBeGreaterThan(0);
  } finally {
    if (connected) await link('disconnect');
    else if ((await profile()).links.some(item => item.provider === 'discord')) await link('cancel');
    await save({ ...original.settings, revision: (await read()).settings.revision });
    await admin.close();
    await bot.dispose();
  }
});
