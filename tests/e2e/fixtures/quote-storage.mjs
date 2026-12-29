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
  const merge = async target => {
    const path = '/api/Quotes/speakers';
    const { revision } = await (await page.request.get(path)).json();
    await expect(await page.request.put(path, {
      headers, data: { revision, source: 'Storage Alias', target },
    })).toBeOK();
  };
  await merge('Storage Target');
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
  const duplicate = await capture(original, 200);
  // BSON timestamps round-trip at millisecond precision.
  expect({ ...duplicate, ingestedAt: Date.parse(duplicate.ingestedAt) }).toEqual({
    ...quote, ingestedAt: Date.parse(quote.ingestedAt), quotedPersons: ['Sam', 'Jo'], quoteText: 'Sam: "Ready?"\nJo: "Yes, Alex!"',
  });

  const selection = '/api/Quotes/selection';
  const ids = await (await page.request.get(selection + '/visible?guildId=200000000000000593')).json();
  expect(ids).toHaveLength(3302);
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
  await context.close();
} finally {
  await browser.close();
  await bot.dispose();
}
