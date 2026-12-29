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
    await page.getByRole('button', { name: 'Refresh Alerts' }).click();
    await expect(page.getByText(/Last DM sent/)).toBeVisible();

    // Recreate a target to trigger a genuinely new event for the fixture.
    const again = async () => {
      await save({ targets: [] });
      await save({ targets });
    };
    // Run the compiled bot against the actual queue, replacing only Discord's transport.
    const { deliverPriceAlerts } = await import('/bot/dist/services/priceAlerts.js');
    const sent = [];
    const discord = { isReady: () => true, users: { send: async (id, options) => sent.push({ id, options }) } };
    await again();
    await deliverPriceAlerts(discord);
    await deliverPriceAlerts(discord);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ id: firstDiscordId, options: {
      enforceNonce: true, nonce: expect.stringMatching(/^[a-f0-9]{24}$/), allowedMentions: { parse: [] },
    } });
    expect(sent[0].options.content).toContain('Fixture Alpha');
    expect(sent[0].options.content).toContain((amount / 100).toFixed(2) + ' USD');
    expect(sent[0].options.content).toContain('https://hub.example.org/community/wishlists?view=alerts');
    expect((await read()).discord.status).toBe('ready');
    await again();
    await page.reload();
    await expect(dm).toBeChecked();
    await dm.uncheck();
    await apply.click();
    await expect.poll(async () => (await read()).settings.discordDm).toBe(false);
    await deliverPriceAlerts(discord);
    expect(sent).toHaveLength(1);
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
    // A new store currency pauses delivery. Opt-out must not require wiping
    // targets or accepting the new currency. Keep the real opt-out request.
    await page.route('**' + path, async route => {
      if (route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), currentCountry: 'ca', currentCurrency: 'CAD' } });
    });
    await page.reload();
    await expect(apply).toBeDisabled();
    await page.getByRole('button', { name: 'Turn Off Discord DMs' }).click();
    await expect(page.getByText(/Your price targets are unchanged/)).toBeVisible();
    expect((await read()).settings).toMatchObject({ discordDm: false, currency: 'USD', targets });
    expect((await claim()).status()).toBe(204);
    await page.unroute('**' + path);
    await save({ discordDm: true });
    await again();
    await link('disconnect');
    connected = false;
    // Disconnection clears the subscription even before a bot polls the queue.
    expect((await read()).discord).toMatchObject({ status: 'unlinked', subscribed: false });
    expect((await claim()).status()).toBe(204);
    expect((await read()).settings.discordDm).toBe(false);
    expect((await read()).inbox.length).toBeGreaterThan(0);

    // Re-verifying the same account never restores old consent. An admin
    // revocation also invalidates an outstanding delivery receipt.
    await link('request');
    const next = await profile();
    const review = (action, revision, code) => reviewer.request.post(connections + '/review', {
      headers: adminHeaders, data: { ...account, sessionId: reviewerId, action, confirmed: true,
        memberId: row.memberId, revision, group, code },
    });
    expect((await review('approve', next.revision, next.links.find(link => link.provider === 'discord').code)).status()).toBe(204);
    connected = true;
    expect((await read()).discord).toMatchObject({ status: 'ready', subscribed: false });
    expect((await claim()).status()).toBe(204);
    await save({ discordDm: true });
    await again();
    const outstanding = await (await claim()).json();
    expect((await review('revoke', (await profile()).revision)).status()).toBe(204);
    connected = false;
    await complete(outstanding, 'sent', 409);
    const revoked = await read();
    expect(revoked.discord).toMatchObject({ status: 'unlinked', subscribed: false });
    expect(revoked.settings).toMatchObject({ targets, enabled: true, discordDm: false });
  } finally {
    if (connected) await link('disconnect');
    else if ((await profile()).links.some(item => item.provider === 'discord')) await link('cancel');
    await save({ ...original.settings, revision: (await read()).settings.revision });
    await admin.close();
    await bot.dispose();
  }
});

test('a pending DM checkbox cannot follow a refreshed target to another Discord account', async ({ page }) => {
  await restrictNetwork(page.context());
  await signIn(page, 'member');
  const original = await (await page.request.get(path)).json();
  let current = { ...original, settings: { ...original.settings, enabled: true, discordDm: false, targets, discordLinkRevision: 1 },
    discord: { status: 'ready', accountSuffix: '1234', subscribed: false } };
  const writes = [];
  await page.route('**' + path, async route => {
    if (route.request().method() === 'PUT') {
      const body = route.request().postDataJSON();
      writes.push(body);
      current = { ...current, settings: { ...body, revision: body.revision + 1, discordLinkRevision: 2 },
        discord: { ...current.discord, accountSuffix: '5678' } };
    }
    await route.fulfill({ json: current });
  });
  await page.goto('/wishlists?view=alerts');
  const dm = page.getByLabel('Send Discord DMs');
  await expect(page.getByText(/ending in 1234/)).toBeVisible();
  await dm.check();
  await page.getByRole('button', { name: 'Edit Target for Fixture Alpha' }).click();
  await expect(page.getByRole('button', { name: 'Refresh Alerts' })).toBeDisabled();
  await page.getByLabel('Target Price (USD)').fill('17.50');
  await page.getByRole('button', { name: 'Save Target' }).click();
  await expect(page.getByText(/ending in 5678/)).toBeVisible();
  await expect(dm).not.toBeChecked();
  await page.getByRole('button', { name: 'Save Preferences' }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes.map(item => item.discordDm)).toEqual([false, false]);
});
