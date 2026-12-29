// Run this after the ordinary browser tests. The runner checks these two
// documents in Mongo itself before tearing down the disposable database.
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
  await context.close();
} finally {
  await browser.close();
  await bot.dispose();
}
