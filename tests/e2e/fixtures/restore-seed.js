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
  const final = '0123456789abcdef01234567';
  catalog.brackets.insertOne({ _id: final, size: 2, teams: ['A', 'B'], rounds: ['Final'], revision: 3, winners: ['A'] });
  catalog.bracketPicks.insertMany([
    { _id: final + ':user:endpoint-test-member', winners: ['A'], revision: 4, displayName: 'Example' },
    { _id: final + ':user:with:colon', winners: [null], revision: 2 },
    { _id: final + ':browser:1234567890abcdef1234567890abcdef', winners: ['B'], revision: 1, displayName: 'Player' },
    { _id: final + ':member:30eb3eb3cc8ca7425d0632a0b658845281080d0e328cedb22364d77d728a8244',
      winners: ['B'], revision: 3, displayName: 'Other issuer' },
  ]);
  catalog.memberProfiles.insertOne({ _id: 'member', displayName: 'Example', revision: NumberLong('2'),
    platforms: { steam: { username: 'Example', shared: true }, discord: { username: 'Private' },
      'legacy-platform': { url: 'https://example.test', shared: true } } });
  const ownershipKeys = ['steam:76561198000000001', 'discord:100000000000000001'];
  const verifiedAt = new Date();
  catalog.memberConnections.insertOne({ _id: 'member', login: 'Example', revision: NumberLong('2'), ownershipKeys,
    links: [{ provider: 'steam', accountId: '76561198000000001', requestedAt: verifiedAt, verifiedAt, group: ownershipKeys },
      { provider: 'discord', accountId: '100000000000000001', requestedAt: verifiedAt, verifiedAt, group: ownershipKeys }],
    history: [{ action: 'approve', actorId: 'admin', actorLogin: 'Reviewer', at: verifiedAt, group: ownershipKeys,
      provider: 'steam', accountId: '76561198000000001' }] });
  catalog.memberConnections.createIndex({ ownershipKeys: 1 }, { name: 'unique_verified_owner', unique: true, sparse: true });
  const alert = { appId: 200, name: 'Fixture Alpha', country: 'us', currency: 'USD', store: 'Steam',
    amount: NumberDecimal('1200'), observedAt: verifiedAt, createdAt: verifiedAt };
  catalog.priceWatches.insertMany([
    { _id: 'member', settings: { country: 'us', currency: 'USD', timeZoneId: 'UTC', revision: NumberLong('2'),
      enabled: true, discordDm: true, targets: [{ appId: 200, amount: 1500 }] },
      inbox: [alert], lastDeals: [alert], version: NumberLong('4'),
      discord: { accountId: '100000000000000001', verifiedAt, dueAt: new Date(verifiedAt.getTime() + 90000),
        pending: [], digest: { token: '0'.repeat(32), nonce: '1'.repeat(24), attempts: 1, alerts: [alert] } } },
    ...['paused', 'unlinked'].map(_id => ({ _id, settings: { country: 'us', currency: 'USD',
      enabled: false, targets: [{ appId: 200, amount: 1500 }] }, inbox: [] })),
  ]);
  catalog.priceWatches.createIndex({ 'discord.dueAt': 1 }, { name: 'discord_alerts_due', sparse: true });
  catalog.priceWatches.createIndex({ 'discord.digest.token': 1 },
    { name: 'discord_alert_receipt', unique: true, sparse: true });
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
