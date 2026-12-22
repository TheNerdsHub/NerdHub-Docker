const games = db.getSiblingDB('NH-Games');
const quotes = db.getSiblingDB('NH-Quotes');
const first = '76561198000000001';
const second = '76561198000000002';
const date = ISODate('2024-04-03T12:00:00Z');

function price(amount, formatted, discount = 0) {
  return {
    currency: 'USD',
    initial: NumberDecimal('2500'),
    final: NumberDecimal(String(amount)),
    initialFormatted: '$25.00',
    finalFormatted: formatted,
    discountPercent: discount
  };
}

games.games.insertMany([
  { appid: 200, name: 'Fixture Alpha', shortDescription: 'A cooperative fixture game.',
    detailedDescription: '<p>Fixture campaign overview</p>',
    pcRequirements: { minimum: '<b>8 GB RAM</b>' },
    linuxRequirements: { minimum: '64-bit Linux' },
    priceOverview: price(1999, '$19.99', 20), genres: [{ description: 'Action' }],
    categories: [{ description: 'Multi-player' }], platforms: { windows: true, linux: true },
    metacritic: { score: 94 }, ownedBy: { steamId: [first, second] },
    partyPlay: { minPlayers: 2, maxPlayers: 4, singleCopy: false },
    PlaytimeByUser: { [first]: { playtime_forever: 120, rtime_last_played: NumberLong('1712145600'),
      playtime_linux_forever: 45 } } },
  { appid: 201, name: 'Fixture Alpine', genres: [{ description: 'Adventure' }],
    priceOverview: price(1299, '$12.99'), platforms: { windows: true }, ownedBy: { steamId: [first] } },
  { appid: 202, name: 'Fixture Free', isFree: true, platforms: { windows: true } },
  { appid: 203, name: 'Fixture Unpriced', priceOverview: price(899, '$8.99', 60) },
  { appid: 204, name: 'Fixture Stale', priceOverview: price(799, '$7.99', 65) },
  { appid: 205, name: 'Fixture Blocklisted', priceOverview: price(1299, '$12.99') }
].map(game => ({
  LastModifiedTime: date.toISOString(),
  headerImage: 'https://app:8443/TheNerdsLogo.png',
  priceObservation: { status: 'priced', country: 'us', checkedAt: date, observedAt: date },
  ...game
})));
games.games.insertMany(Array.from({ length: 51 }, (_, index) => ({
  name: 'Local fixture ' + String(index).padStart(2, '0'),
  isFree: true,
  LastModifiedTime: date.toISOString()
})));
games.UserMappings.insertMany([
  { _id: first, username: 'FirstPlayer', nickname: 'First fixture player', discordId: '100000000000000001' },
  { _id: second, username: 'SecondPlayer', nickname: 'Second fixture player', discordId: '100000000000000002' }
]);
games.appBlacklist.insertOne({ AppId: 205 });

quotes.quotes.insertMany(Array.from({ length: 52 }, (_, index) => ({
  quoteText: 'Seed quote ' + String(index).padStart(2, '0'),
  quotedPersons: [index % 2 === 0 ? 'Alice' : 'Bob'],
  submitter: 'Fixture submitter',
  channelName: index % 2 === 0 ? 'lounge' : 'general',
  channelId: '200000000000000001',
  discordUserId: '100000000000000001',
  messageId: String(30000 + index),
  timestamp: new Date(date.getTime() + 60_000 * index)
})));
