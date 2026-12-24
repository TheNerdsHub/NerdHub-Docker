const catalog = db.getSiblingDB('NH-Games');
const date = ISODate('2024-04-03T12:00:00Z');
const firstOwner = '76561198000000001';
const secondOwner = '76561198000000002';
const genres = ['Action', 'Adventure', 'Puzzle'];
catalog.games.updateMany({ appid: { $gt: 0 } }, { $set: { headerImage: '/covers/cover-0.webp' } });

catalog.games.insertMany(Array.from({ length: 240 }, (_, index) => {
  const genre = genres[index % genres.length];
  return {
    // Equal owner counts are ordered by ObjectId. Fixture scripts run in
    // different mongosh processes, so generated IDs can change the first card.
    _id: ObjectId((3000 + index).toString(16).padStart(24, '0')),
    appid: 3000 + index,
    name: `Benchmark ${genre} ${String(index).padStart(3, '0')}`,
    shortDescription: 'Explore a cooperative library fixture with friends.',
    detailedDescription: '<p>Benchmark campaign overview with chapters, cooperative missions, and replay challenges.</p>',
    headerImage: `/covers/cover-${index % 8}.webp`,
    LastModifiedTime: date.toISOString(),
    categories: [{ description: 'Multi-player' }],
    genres: [{ description: genre }],
    platforms: { windows: true, linux: index % 2 === 0 },
    pcRequirements: { minimum: '<b>8 GB RAM</b><br>64-bit Windows' },
    linuxRequirements: { minimum: '64-bit Linux' },
    metacritic: { score: 65 + index % 30 },
    isFree: false,
    priceOverview: {
      currency: 'USD', initial: NumberDecimal('2400'), final: NumberDecimal('1200'),
      initialFormatted: '$24.00', finalFormatted: '$12.00', discountPercent: 50,
    },
    priceObservation: { status: 'priced', country: 'us', checkedAt: date, observedAt: date },
    ownedBy: { steamId: index % 2 === 0 ? [firstOwner, secondOwner] : [firstOwner] },
    PlaytimeByUser: {
      [firstOwner]: { playtime_forever: 125, playtime_linux_forever: 45, rtime_last_played: NumberLong('1712145600') },
      [secondOwner]: { playtime_forever: 90, playtime_windows_forever: 90, rtime_last_played: NumberLong('1712145600') },
    },
  };
}));
