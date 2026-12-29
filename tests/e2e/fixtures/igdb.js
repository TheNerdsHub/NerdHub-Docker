// Seeded only by run.sh --igdb. Twenty linked editions plus one provider outage case.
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
