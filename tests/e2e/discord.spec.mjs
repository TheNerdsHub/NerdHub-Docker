import { expect, test } from '@playwright/test';
import { botToken, client, firstDiscordId, firstSteamId, secondSteamId } from './support.mjs';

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
    deferReply: async () => { interaction.deferred = true; },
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
  expect(byId.url).toContain('/app/200');
  expect(byId.fields.find(field => field.name.includes('Owned By')).value).toContain('First fixture player');

  const ambiguous = embed(await runCommand('games/getGame', { name: 'Fixture Al' }));
  expect(ambiguous.title).toContain('Multiple games');
  expect(ambiguous.description).toContain('Fixture Alpine');
  expect(await runCommand('games/getGame', { appid: 999 })).toEqual(['No game found with App ID 999.']);

  const random = embed(await runCommand('games/randomGame', { genre: 'action', platform: 'linux' }));
  expect(random.title).toContain('Fixture Alpha');
  expect(await runCommand('games/randomGame', { genre: 'unknown' })).toEqual(['No games found with the specified filters.']);

  const shared = await runCommand('games/sharedGame', { users: `${firstSteamId},${secondSteamId},missing-user` });
  expect(shared[0].content).toContain('missing-user');
  expect(embed(shared).description).toContain('Fixture Alpha');
});

test('linking, monitoring, quote capture, daily/random quotes, ping, and readiness commands', async () => {
  const steamId = '76561198000000029';
  const linked = embed(await runCommand('users/linkSteam', { steamid: steamId, username: 'FixtureBotUser' },
    { user: { id: '100000000000000029' } }));
  expect(linked.description).toContain(steamId);
  const rejected = await runCommand('users/linkSteam', { steamid: steamId, username: 'FixtureBotUser' },
    { user: { id: '100000000000000099' } });
  expect(rejected[0]).toMatch(/already linked/);
  const relink = await runCommand('users/linkSteam', { steamid: '76561198000000030', username: 'FixtureBotUser' },
    { user: { id: '100000000000000029' } });
  expect(relink[0]).toMatch(/Steam or Discord account is already linked/);

  const channel = {
    id: '200000000000000071', name: 'bot-fixture', type: 0,
    isTextBased: () => true, isDMBased: () => false,
  };
  const guild = { id: '200000000000000072', channels: { cache: new Map([[channel.id, channel]]) } };
  expect(embed(await runCommand('quotes/quoteStatus', {}, { guild })).description).toContain('No Configuration');
  expect(embed(await runCommand('quotes/setQuoteChannel', { channel }, { guild })).title).toContain('Quote Channel Set');
  expect(embed(await runCommand('quotes/quoteStatus', {}, { guild })).description).toContain('Single Channel');

  const { handleQuoteMessage } = await import('/bot/dist/services/quoteService.js');
  const reactions = [];
  const message = {
    id: '300000000000000071', content: '"Bot-captured fixture" - Alice', guild, channel, channelId: channel.id,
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
    const response = await api.get('/api/Quotes/page', { params: { search: 'Bot-captured fixture' } });
    await expect(response).toBeOK();
    const result = await response.json();
    expect(result.total).toBe(1);
    expect(result.items[0]).toMatchObject({ quoteText: 'Bot-captured fixture', messageId: message.id });
  } finally {
    await api.dispose();
  }

  expect(embed(await runCommand('quotes/randomQuote')).description).toBeTruthy();
  expect(embed(await runCommand('quotes/quoteOfTheDay')).title).toMatch(/quote of the day/i);
  expect(await runCommand('utility/ping')).toEqual(['Pong!']);
  expect(embed(await runCommand('utility/checkHealth')).title).toMatch(/healthy/i);
});
