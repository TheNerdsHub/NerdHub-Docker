{
  const catalog = db.getSiblingDB('NH-Games');
  const archive = db.getSiblingDB('NH-Quotes');
  const target = catalog.games.findOne({ appid: 200 })._id;
  const source = catalog.games.findOne({ appid: 201 })._id;
  const image = BinData(0, 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVQI12N0a9ryn4GBgYGJAQoAJXoCf5fo1zkAAAAASUVORK5CYII=');
  catalog.games.updateOne({ _id: target }, { $set: { manualCover: image, manualCoverContentType: 'image/png' } });
  catalog.games.createIndex({ appid: 1 }, { unique: true, sparse: true });
  catalog.gameMerges.insertOne({ _id: 'catalog', parents: { [source.toString()]: target }, revision: NumberLong('1') });
  catalog.scheduledTasks.insertOne({ _id: 'nightly', task: { kind: 'prices' }, frequency: 'daily', enabled: false });
  catalog.brackets.insertOne({ _id: 'finals', revision: NumberLong('3'), winners: [1, 2] });
  catalog.bracketPicks.insertOne({ _id: 'finals:member', bracketId: 'finals', winners: [1, 2] });
  catalog.memberProfiles.insertOne({ _id: 'member', displayName: 'Example', revision: NumberLong('2'),
    platforms: { steam: { username: 'Example', shared: true }, discord: { username: 'Private' },
      'legacy-platform': { url: 'https://example.test', shared: true } } });
  const ownershipKeys = ['steam:76561198000000001', 'discord:100000000000000001'];
  const verifiedAt = new Date();
  catalog.memberConnections.insertOne({ _id: 'member', login: 'Example', revision: NumberLong('2'), ownershipKeys,
    links: [{ provider: 'steam', accountId: '76561198000000001', requestedAt: verifiedAt, verifiedAt, group: ownershipKeys }],
    history: [{ action: 'approve', actorId: 'admin', actorLogin: 'Reviewer', at: verifiedAt, group: ownershipKeys,
      provider: 'steam', accountId: '76561198000000001' }] });
  catalog.memberConnections.createIndex({ ownershipKeys: 1 }, { name: 'unique_verified_owner', unique: true, sparse: true });
  catalog.priceWatches.insertOne({ _id: 'member', settings: { country: 'us', currency: 'USD',
    enabled: false, targets: [{ appId: 200, amount: 1500 }] }, inbox: [] });
  catalog.libraryReviews.insertOne({ _id: 'steam:sample', source: 'Steam', missing: [{ appId: 201 }] });
  catalog.updateJobs.insertOne({ _id: 'completed', phase: 'Completed', attemptId: 'sample' });
  catalog.partySuggestions.insertOne({ _id: 'review', gameId: target, summary: 'Two-player mod' });
  archive.quotes.updateOne({ quoteText: 'Seed quote 00' }, { $set: { archived: true } });
  const daily = archive.quotes.findOne({ quoteText: 'Seed quote 01' })._id.toString();
  archive.dailyRotations.insertOne({
    _id: 'website', day: new Date('2026-12-29T00:00:00Z'), current: daily, served: [daily], revision: NumberLong('1'),
  });
  archive.getCollection('speaker-aliases').insertOne({
    _id: 'speakers', revision: NumberLong('1'), rules: [{ source: 'Ally', target: 'Alice' }],
  });
  archive.getCollection('quote-categories').insertMany([
    { guildId: '20001', updatedAt: new Date(1000), categoryId: 'older' },
    { guildId: '20001', updatedAt: new Date(2000), categoryId: 'newer' },
  ]);
}
