// Seeded only by run.sh --igdb. Twenty linked editions, one outage case and a Steam-only game.
const collection = db.getSiblingDB('NH-Games').games;
const cdn = 'https://images.igdb.com/igdb/image/upload/';
collection.insertMany(Array.from({ length: 21 }, (_, i) => {
  const igdbId = 970000 + i;
  const game = {
    _id: ObjectId('671ad000000000000000' + String(i).padStart(4, '0')),
    igdbId: NumberLong(String(igdbId)),
    name: 'Art sample ' + String(i + 1).padStart(2, '0'),
    LastModifiedTime: '2026-01-18T00:00:00.000Z',
    platformName: i < 10 ? 'PC' : i < 15 ? 'Nintendo Switch' : 'Xbox',
    headerImage: cdn + 't_cover_big/co' + igdbId + '.jpg',
  };
  if (i === 1 || i === 10) delete game.headerImage;
  if (i === 4) {
    // Binary-only legacy upload. No URL or manualFields marker.
    delete game.headerImage;
    game.manualCover = BinData(0, 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA');
  }
  if (i === 5) game.manualFields = ['headerImage'];
  if (i === 6) {
    game.appid = 761006;
    game.headerImage = 'https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/761006/header.jpg';
  }
  if (i === 7) game.headerImage = '/TheNerdsStill.png';
  if (i === 8) game.headerImage = cdn + 't_720p/ar' + igdbId + '.jpg';
  if (i === 9) game.headerImage = cdn + 't_720p/unknown.jpg';
  return game;
}));

// A native Steam record with a prior local correction and a suppressed seller.
// Only a Steam-to-IGDB pass should bring it into the IGDB artwork and link jobs.
const owner = '76561198000000001';
const observedAt = ISODate('2026-01-18T00:00:00Z');
collection.insertOne({
  _id: ObjectId('671ad0000000000000000021'),
  appid: 780120, name: 'PEAK', type: 'game', platforms: { windows: true },
  headerImage: '/TheNerdsStill.png', shortDescription: 'A Steam climbing game.',
  genres: [{ description: 'Adventure' }], notes: 'Keep our group notes.',
  ownedBy: { steamId: [owner] }, PlaytimeByUser: { [owner]: { playtime_forever: 120 } },
  priceObservation: { status: 'priced', country: 'us', checkedAt: observedAt, observedAt },
  priceOverview: {
    currency: 'USD', initial: NumberDecimal('2500'), final: NumberDecimal('1999'),
    initialFormatted: '$25.00', finalFormatted: '$19.99', discountPercent: 20,
  },
  manualFields: ['storefronts'], excludedStoreIds: ['googleplay'],
  storefronts: [{ name: 'GOG', storeId: 'gog', url: 'https://www.gog.com/game/peak_corrected', priority: 2 }],
  LastModifiedTime: observedAt.toISOString(),
});
