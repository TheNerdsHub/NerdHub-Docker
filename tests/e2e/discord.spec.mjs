import { expect, test } from '@playwright/test';
import { botToken, client, firstDiscordId, firstSteamId, secondSteamId, signIn, restrictNetwork } from './support.mjs';

async function runCommand(module, options = {}, extra = {}) {
  const { default: command } = await import(`/bot/dist/commands/${module}.js`);
  const replies = [];
  const interaction = {
    options: {
      getInteger: key => options[key] ?? null,
      getString: key => options[key] ?? null,
      getChannel: key => options[key] ?? null,
    },
    user: { id: firstDiscordId },
    memberPermissions: { has: flag => flag === 8n },
    deferReply: async options => {
      if (module === 'games/sharedGame') expect(options.flags).toBe(64);
      interaction.deferred = true;
    },
    deleteReply: async () => {},
    editReply: async value => { replies.push(value); },
    followUp: async value => { replies.push(value); },
    reply: async value => { replies.push(value); },
    ...extra,
  };
  await command.execute(interaction);
  expect(replies.length, `Expected a response from ${module}`).toBeGreaterThan(0);
  return replies;
}

function embed(replies) {
  return replies.at(-1).embeds?.[0]?.toJSON();
}

test('game commands use the real API and report lookup and ownership results', async () => {
  const byId = embed(await runCommand('games/getGame', { appid: 200 }));
  expect(byId.title).toContain('Fixture Alpha');
  expect(byId.url).toBe('https://hub.example.org/community/games/200');
  expect(byId.fields.find(field => field.name.includes('Owned By')).value).toContain('First fixture player');

  const ambiguous = embed(await runCommand('games/getGame', { name: 'Fixture Al' }));
  expect(ambiguous.title).toContain('Multiple games');
  expect(ambiguous.description).toContain('Fixture Alpine');
  expect(await runCommand('games/getGame', { appid: 999 })).toEqual(['No game found with App ID 999.']);

  const random = embed(await runCommand('games/randomGame', { genre: 'action', platform: 'linux' }));
  expect(random.title).toContain('Fixture Alpha');
  expect(random.url).toBe('https://hub.example.org/community/games/200');
  expect(random.description).toContain('"hide & seek"');
  expect(random.fields.at(-1).value).toContain('https://store.steampowered.com/app/200');
  expect(random.fields.at(-1).value).toContain('https://www.gog.com/game/fixture');
  expect(await runCommand('games/randomGame', { genre: 'unknown' })).toEqual(['No games found with the specified filters.']);

  const shared = await runCommand('games/sharedGame', {
    users: `${firstSteamId},${secondSteamId},missing-user`, party_size: 2,
  });
  expect(shared[0].content).toContain('missing-user');
  expect(embed(shared).description).toContain('2 players (from 3 available)');
  expect(embed(shared).description).toContain('Fixture Alpha');
});

test('quote help, monitoring, capture, daily/random quotes, ping, and readiness commands', async () => {
  const channel = {
    id: '200000000000000071', name: 'bot-fixture', type: 0,
    isTextBased: () => true, isDMBased: () => false,
  };
  const guild = { id: '200000000000000072', channels: { cache: new Map([[channel.id, channel]]) } };
  const help = await runCommand('quotes/howToQuote', {}, { guild, memberPermissions: { has: () => false } });
  expect(help).toHaveLength(1);
  expect(help[0].flags).toBe(64);
  expect(embed(help).description).toContain('> Quotee 2: "Notice how it spans multiple lines"');
  expect(embed(await runCommand('quotes/quoteStatus', {}, { guild })).description).toContain('No Configuration');
  expect(embed(await runCommand('quotes/setQuoteChannel', { channel }, { guild })).title).toContain('Quote Channel Set');
  expect(embed(await runCommand('quotes/quoteStatus', {}, { guild })).description).toContain('Single Channel');

  const { handleQuoteMessage } = await import('/bot/dist/services/quoteService.js');
  const reactions = [];
  const message = {
    id: '300000000000000071', content: '“Bot-captured fixture” - aLiCe', guild, channel, channelId: channel.id,
    author: { id: firstDiscordId, bot: false, username: 'BotFixtureSubmitter', displayName: 'Bot Fixture Submitter' },
    createdAt: new Date('2024-05-02T12:00:00Z'),
    react: async emoji => { reactions.push(emoji); },
  };
  await handleQuoteMessage({ ...message, content: 'Ordinary conversation' });
  expect(reactions).toEqual([]);
  await handleQuoteMessage({ ...message, channelId: '200000000000000099' });
  expect(reactions).toEqual([]);
  await handleQuoteMessage(message);
  await handleQuoteMessage(message);
  expect(reactions).toHaveLength(2);

  const api = await client(undefined, botToken);
  try {
    const response = await api.get('/api/Quotes/page', { params: { guildId: guild.id, search: 'Bot-captured fixture' } });
    await expect(response).toBeOK();
    const result = await response.json();
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({
      quoteText: 'Bot-captured fixture', messageId: message.id, quotedPersons: ['Alice'], submitter: 'First fixture player',
    });
  } finally {
    await api.dispose();
  }

  expect(embed(await runCommand('quotes/findQuote', { search: 'Bot-captured' }, { guild })).fields[0].value).toContain('Bot-captured fixture');
  expect(embed(await runCommand('quotes/randomQuote', {}, { guild })).description).toContain('Bot-captured fixture');
  const textOnly = await runCommand('quotes/quoteOfTheDay', {}, { guild });
  expect(embed(textOnly).title).toMatch(/quote of the day/i);
  expect(textOnly[0].files).toBeUndefined();
  const poster = await runCommand('quotes/quoteOfTheDay', {}, { guild, appPermissions: { has: flag => flag === 32768n } });
  expect(poster).toHaveLength(1);
  expect(embed(poster).description).toEqual(embed(textOnly).description);
  expect(embed(poster).image.url).toBe('attachment://quote-of-the-day.jpg');
  expect(poster[0].files[0].attachment.length).toBeGreaterThan(10_000);
  expect(await runCommand('utility/ping')).toEqual(['Pong!']);
  const health = embed(await runCommand('utility/checkHealth'));
  expect(health.title).toMatch(/healthy/i);
  expect(health.fields[0].value).toBe('https://hub.example.org/community/api/Version/ready');
  expect(JSON.stringify(health)).not.toContain('app:8443');
});

test('Game Night creates an opt-in private Discord preview from a phone', async ({ page, context }) => {
  await restrictNetwork(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, 'member');
  await page.goto('/game-night');
  await page.getByLabel('First fixture player').check();
  await page.getByLabel('Second fixture player').check();
  expect(await page.getByLabel('Purchases').inputValue()).toBe('0');
  await page.getByRole('button', { name: 'Find Games' }).click();
  const card = page.getByRole('article').filter({ hasText: 'Fixture Alpha' });
  await expect(card).toContainText('All 2 players have compatible copies');
  await card.getByRole('button', { name: 'Add to Shortlist' }).click();
  await page.getByRole('button', { name: /^(Save|Replace) Group Shortlist$/ }).click();
  await expect(page.getByText('Group shortlist saved.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const guild = { id: '200000000000000001' };
  const result = embed(await runCommand('games/shortlist', {}, { guild }));
  expect(result.fields[0].name).toContain('Fixture Alpha');
  expect(JSON.stringify(result)).not.toContain(firstSteamId);
  await page.reload();
  await expect(page.getByRole('link', { name: 'Fixture Alpha' })).toBeVisible();
  await page.getByLabel('First fixture player').check();
  await page.getByLabel('Second fixture player').check();
  await page.getByLabel('Mods').selectOption('only');
  await expect(page.locator('code')).toHaveCount(0);
  await page.getByRole('button', { name: 'Find Games' }).click();
  await expect(page.getByText(/No confirmed modes/)).toBeVisible();
});
