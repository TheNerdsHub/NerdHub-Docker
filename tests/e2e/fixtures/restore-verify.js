{
  const origin = new Mongo('127.0.0.1:27117');
  const verified = [];
  for (const name of ['NH-Games', 'NH-Quotes']) {
    const source = origin.getDB(name);
    const target = db.getSiblingDB(name);
    for (const table of source.getCollectionNames().sort()) {
      const before = source.getCollection(table);
      const after = target.getCollection(table);
      const rows = collection => EJSON.stringify(collection.find({}).sort({ _id: 1 }).toArray(), { relaxed: false });
      assert.deepStrictEqual(rows(before), rows(after), 'Restored BSON differs in ' + table);
      assert.deepStrictEqual(before.getIndexes().map(i => i.name).sort(), after.getIndexes().map(i => i.name).sort());
      verified.push(table);
    }
  }
  for (const name of ['games', 'gameMerges', 'quotes', 'dailyRotations', 'speaker-aliases', 'brackets', 'bracketPicks', 'scheduledTasks',
      'memberProfiles', 'memberConnections', 'priceWatches', 'libraryReviews', 'updateJobs', 'partySuggestions']) {
    assert(verified.includes(name), 'Missing fixture ' + name);
  }
  const games = db.getSiblingDB('NH-Games');
  assert.deepStrictEqual(db.getSiblingDB('NH-Quotes').quotes.countDocuments({ archived: true }), 1);
  assert(games.games.findOne({ appid: 200 }).manualCover.length() > 32);
  assert(games.games.getIndexes().some(index => index.unique && index.key.appid === 1));
  print('Verified restored documents for ' + verified.join(', '));
}
