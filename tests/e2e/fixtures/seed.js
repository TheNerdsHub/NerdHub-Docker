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
  { appid: 200, name: 'Fixture Alpha', priceObservation: { status: 'priced', country: 'us', checkedAt: new Date(), observedAt: new Date() }, shortDescription: 'A cooperative &quot;hide &amp; seek&quot; game.',
    storefronts: [{ name: 'GOG', productId: 'fixture', url: 'https://www.gog.com/game/fixture', priority: 2 }],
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
    priceOverview: price(1299, '$12.99'), platforms: { windows: true }, ownedBy: { steamId: [first] },
    usPrices: { checkedAt: date, stale: false, offers: [
      // The configured seller has been renamed and the original alias removed.
      { store: { name: 'Former seller label', storeId: 'gog', productId: 'alpine', url: 'https://www.gog.com/game/alpine', priority: 2 },
        price: price(999, '$9.99', 60), expiry: new Date(Date.now() + 86400000) },
    ] } },
  { appid: 202, name: 'Fixture Free', isFree: true, priceObservation: { status: 'free', country: 'us', checkedAt: date, observedAt: date }, platforms: { windows: true }, notes: '   ' },
  { appid: 203, name: 'Fixture Unpriced', priceOverview: price(899, '$8.99', 60) },
  { appid: 204, name: 'Fixture Stale', priceOverview: price(799, '$7.99', 65) },
  // A previous store region reported this game as free. The matching US
  // listing should still win, even when Steam has a cached isFree flag.
  { appid: 205, name: 'Fixture Blocklisted', isFree: true,
    priceObservation: { status: 'free', country: 'ca', checkedAt: date, observedAt: date },
    usPrices: { checkedAt: date, stale: false, offers: [
      { store: { name: 'Legacy display name', providerSource: 'GOG.com', url: 'https://www.gog.com/game/fixture-205', priority: 2 },
        price: price(1299, '$12.99'), expiry: null },
    ] } }
].map(game => ({
  LastModifiedTime: date.toISOString(),
  headerImage: '/TheNerdsStill.png',
  priceObservation: { status: 'priced', country: 'us', checkedAt: date, observedAt: date },
  ...game
})));
games.games.insertMany(Array.from({ length: 51 }, (_, index) => ({
  name: 'Local fixture ' + String(index).padStart(2, '0'),
  isFree: true,
  ...(index === 49 ? {
    // A PC product and its Xbox website as stored before the platform registry.
    platformName: 'PC (Windows)', librarySource: 'Xbox',
    storefronts: [
      { name: 'Microsoft Store', productId: '9PJ8266BHFWN', url: 'https://www.microsoft.com/en-us/p/-1-/9PJ8266BHFWN', priority: 3, group: 'PC' },
      { name: 'Xbox', url: 'https://www.xbox.com/en-US/games/store/minecraft-java-edition/9PJ8266BHFWN', priority: 101, group: 'Console' },
    ],
  } : {}),
  ...(index === 50 ? {
    storefronts: [
      { name: 'Microsoft', productId: 'pc', url: 'https://www.microsoft.com/store/pc', priority: 0 },
      { name: 'Xbox', productId: 'console', url: 'https://www.xbox.com/game/console', priority: 0 },
      { name: 'Xbox Store', productId: 'console', url: 'https://www.xbox.com/game/console', priority: 0 },
    ],
    usPrices: { checkedAt: date, stale: true, offers: [
      { store: { name: 'Humble Store', url: 'https://www.humblebundle.com/store/fixture', priority: 0 },
        price: price(1299, '$12.99'), expiry: null },
      { store: { name: 'Green Man Gaming', url: 'https://www.greenmangaming.com/games/fixture', priority: 0 },
        price: price(599, '$5.99'), expiry: date },
    ] },
  } : {}),
  LastModifiedTime: date.toISOString()
})));
games.UserMappings.insertMany([
  { _id: first, username: 'FirstPlayer', nickname: 'First fixture player', discordId: '100000000000000001' },
  { _id: second, username: 'SecondPlayer', nickname: 'Second fixture player', discordId: '100000000000000002' }
]);
games.steamWishlists.insertMany([
  { _id: first, status: 'synced', syncedAt: new Date(),
    items: [{ appId: 200, priority: 1 }, { appId: 201, priority: 2 }, { appId: 99999, name: 'Not yet in the library', priority: 3 }] },
  { _id: second, status: 'synced', syncedAt: new Date(), items: [{ appId: 200, priority: 1 }, { appId: 200, priority: 2 }] },
  { _id: '76561198000000003', status: 'failed', syncedAt: new Date(), items: [{ appId: 200, priority: 1 }] }
]);
games.appBlacklist.insertOne({ AppId: 205 });

quotes.quotes.insertOne({ quoteText: 'Legacy archive', quotedPersons: ['Legacy'], submitter: 'Unscoped', timestamp: new Date() });
quotes.quotes.insertMany(Array.from({ length: 52 }, (_, index) => ({
  guildId: '200000000000000001',
  quoteText: 'Seed quote ' + String(index).padStart(2, '0'),
  quotedPersons: [index % 2 === 0 ? 'Alice' : 'Bob'],
  submitter: 'Fixture submitter',
  channelName: index % 2 === 0 ? 'lounge' : 'general',
  channelId: '200000000000000001',
  discordUserId: '100000000000000001',
  messageId: String(30000 + index),
  timestamp: new Date(date.getTime() + 60_000 * index)
})));
