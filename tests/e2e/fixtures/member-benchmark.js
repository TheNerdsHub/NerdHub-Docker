// Run only after the isolated app starts. New account mappings use the current schema.
const catalog = db.getSiblingDB('NH-Games');
const archive = db.getSiblingDB('NH-Quotes');
const date = new Date();
const id = value => ObjectId(value.toString(16).padStart(24, '0'));
const gameName = index => 'Perf Game ' + String(index).padStart(4, '0');

// Every other title supports a six-player party. Padded names give stable page boundaries.
catalog.games.insertMany(Array.from({ length: 5000 }, (_, i) => ({
  _id: id(500000 + i), appid: 500000 + i, name: gameName(i), LastModifiedTime: date.toISOString(),
  partyPlay: { minPlayers: 2, maxPlayers: i % 2 ? 2 : 8, singleCopy: false, connection: 'online', stores: ['Steam', 'GOG'] },
  priceOverview: { currency: 'USD', final: NumberDecimal('1500'), initial: NumberDecimal('2500'),
    finalFormatted: '$15.00', discountPercent: 40 },
  priceObservation: { status: 'priced', country: 'us', checkedAt: date, observedAt: date },
  ownedBy: { steamId: ['76561198000000001', '76561198000000002'] },
})));

// Each quote appears in three of 750 equal-sized speaker groups.
const guildId = '200000000000000735';
for (let offset = 0; offset < 15000; offset += 1000) {
  archive.quotes.insertMany(Array.from({ length: 1000 }, (_, j) => {
    const i = offset + j;
    const quotedPersons = [0, 1, 2].map(delta => 'Speaker' + String((i + delta) % 750).padStart(3, '0'));
    const quoteText = quotedPersons.map((name, turn) => `${name}: "Team victory ${i} on turn ${turn}!"`).join('\n');
    return {
      _id: id(800000 + i), guildId, channelId: '400000000000000735', channelName: 'victory',
      messageId: '3000000000000' + String(i).padStart(5, '0'), discordUserId: '100000000000000735',
      submitter: 'Perf Logger', timestamp: new Date(Date.UTC(2025, 0, 1) + i * 1000), quotedPersons, quoteText,
    };
  }));
}

// The one watched game is the last entry in all 50 synced wishlists.
const items = Array.from({ length: 2000 }, (_, i) => ({
  appId: 500000 + i, name: gameName(i), priority: i + 1, addedAt: date,
}));
for (let i = 0; i < 50; i++) {
  const steamId = '76561198000001' + String(i).padStart(3, '0');
  catalog.UserMappings.insertOne({ steamId, username: 'Perf Player ' + i });
  catalog.steamWishlists.insertOne({ _id: steamId, status: 'synced', syncedAt: date, items });
}

if (catalog.games.countDocuments({ partyPlay: { $exists: true }, appid: { $gte: 500000 } }) !== 5000 ||
    archive.quotes.countDocuments({ guildId }) !== 15000 ||
    catalog.steamWishlists.countDocuments({ status: 'synced', items: { $size: 2000 } }) !== 50)
  throw new Error('Member benchmark seed count mismatch.');
