// Run after the browser tests. Check the raw documents in MongoDB before teardown.
import { chromium, expect } from '@playwright/test';
import { app, botToken, client, restrictNetwork, signIn } from './support.mjs';

const bot = await client(app, botToken);
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ baseURL: app, ignoreHTTPSErrors: true });
  await restrictNetwork(context);
  const page = await context.newPage();
  const headers = { 'X-CSRF-TOKEN': await signIn(page, 'admin') };
  const original = {
    guildId: '200000000000000585', messageId: '300000000000000585', discordUserId: '100000000000000585',
    channelId: '400000000000000585', channelName: 'raw-check', submitter: 'Fixture logger',
    timestamp: '2024-02-01T00:00:00Z', quoteText: 'Alex: "Ready?"\nJo: "Yes, Alex!"', quotedPersons: ['Alex', 'Jo'],
  };
  async function capture(data, status) {
    const response = await bot.post('/api/Quotes', { data });
    expect(response.status()).toBe(status);
    return response.json();
  }
  const quote = await capture(original, 201);
  await capture({ ...original, messageId: '300000000000000586',
    quotedPersons: ['Alex', 'Storage Alias', 'Storage Target'] }, 201);
  const directory = '/api/Quotes/speakers';
  const group = await page.request.put(directory + '/groups', { headers, data: {
    name: 'Storage Group', members: ['Storage Alias', 'Jo'],
    revision: (await (await page.request.get(directory)).json()).revision,
  } });
  await expect(group).toBeOK();
  const { id: groupId } = await group.json();
  const groupMembers = async () => {
    const { groups } = await (await page.request.get(directory)).json();
    return groups.find(entry => entry.id === groupId).members;
  };
  const merge = async target => {
    const { revision } = await (await page.request.get(directory)).json();
    await expect(await page.request.put(directory, {
      headers, data: { revision, source: 'Storage Alias', target },
    })).toBeOK();
  };
  await merge('Storage Target');
  expect(await groupMembers()).toEqual(['Storage Target', 'Jo']);
  const path = '/api/Quotes/' + quote.id + '/speakers';
  const { revision, aliasRevision } = await (await page.request.get(path)).json();
  const preview = await page.request.post(path + '/preview', { headers, data: {
    revision, aliasRevision, updateDialogue: true,
    speakers: [{ sourceIndex: 0, name: 'Sam' }, { sourceIndex: 1, name: 'Jo' }],
  } });
  await expect(preview).toBeOK();
  await expect(await page.request.patch(path, {
    headers, data: { revision, token: (await preview.json()).token },
  })).toBeOK();
  await merge(null);
  expect(await groupMembers()).toEqual(['Storage Alias', 'Jo']);
  const duplicate = await capture(original, 200);
  // BSON timestamps round-trip at millisecond precision.
  expect({ ...duplicate, ingestedAt: Date.parse(duplicate.ingestedAt) }).toEqual({
    ...quote, ingestedAt: Date.parse(quote.ingestedAt), quotedPersons: ['Sam', 'Jo'], quoteText: 'Sam: "Ready?"\nJo: "Yes, Alex!"',
  });

  const selection = '/api/Quotes/selection';
  const ids = await (await page.request.get(selection + '/visible?guildId=200000000000000593')).json();
  expect(ids).toHaveLength(3302);
  // Exercise a production-sized library against MongoDB, including shared
  // conversations. A collapsed group must not need another request to open.
  const library = '/api/Quotes/library';
  const responseFor = () => page.waitForResponse(response => new URL(response.url()).pathname === library);
  const loaded = responseFor();
  await page.goto('/quotes?channels=bulk-check');
  const response = await loaded;
  expect(response.status()).toBe(200);
  expect(response.headers()['content-encoding']).toMatch(/^(br|gzip)$/);
  const result = await response.json();
  expect(result.items).toHaveLength(ids.length);
  expect(result.groups.map(group => group.indexes.length)).toEqual([ids.length, ids.length]);
  await expect(page.locator('.quote-grid article')).toHaveCount(2 * ids.length);
  const times = await page.evaluate(path => performance.getEntriesByType('resource')
    .filter(entry => new URL(entry.name).pathname === path)
    .map(({ encodedBodySize, decodedBodySize, duration }) => ({ encodedBodySize, decodedBodySize, duration })), library);
  expect(times).toHaveLength(1);
  console.log('Quote library for 3,302 two-speaker conversations', times[0]);
  await page.getByRole('button', { name: 'Collapse All' }).click();
  const unchanged = responseFor();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect((await unchanged).status()).toBe(304);
  await expect(page.locator('.quote-grid article')).toHaveCount(0);

  const bulk = async (suffix, data, method = 'POST') => {
    const response = await page.request.fetch(selection + '/speakers' + suffix, { headers, method, data });
    await expect(response).toBeOK();
    return response.json();
  };
  const selected = await bulk('', { ids, archived: false });
  const planned = await bulk('/preview', {
    selection: selected.selection, source: 'Me', target: 'Bailey', updateDialogue: true,
  });
  expect(planned).toMatchObject({ selected: 3302, changed: 3301, changedLines: 3301, pages: 331 });
  const last = await bulk('/page', { token: planned.token, page: planned.pages });
  expect(last.items).toHaveLength(1);
  expect(last.items[0].after.quotedPersons).toEqual(['Bailey', 'Charlie']);
  expect(await bulk('', { token: planned.token }, 'PATCH')).toEqual({ changed: 3301, conflicts: 0 });
  const refreshed = responseFor();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  expect((await refreshed).status()).toBe(200);
  const updated = page.getByRole('button', { name: 'Bailey', exact: true });
  await expect(updated).toHaveAttribute('aria-expanded', 'false');
  await updated.click();
  await expect(page.locator('.quote-grid article')).toHaveCount(3301);
  await context.close();
} finally {
  await browser.close();
  await bot.dispose();
}
