// Run with mongosh on a backed-up deployment during a write pause. Default dry
// run. Archives the older records intact before removing them from active use.
{
  const apply = process.env.NERDHUB_CATEGORY_APPLY === 'yes';
  const database = db.getSiblingDB('NH-Quotes');
  const settings = database.getCollection('quote-categories');
  const archive = database.getCollection('quote-category-archive');
  const seen = new Set();
  const older = [];
  for (const row of settings.find({}).sort({ updatedAt: -1, _id: -1 })) {
    if (typeof row.guildId !== 'string' || !/^[1-9][0-9]{0,19}$/.test(row.guildId)) {
      throw new Error('Invalid guild identifier. Review the archive scope manually before deduplication.');
    }
    if (seen.has(row.guildId)) older.push(row);
    seen.add(row.guildId);
  }
  print((apply ? 'Applying' : 'Dry run') + '. Guilds ' + seen.size + ', redundant settings ' + older.length + '.');
  if (apply) {
    for (const row of older) {
      if (archive.findOne({ _id: row._id }) === null) archive.insertOne(row);
      const copy = archive.findOne({ _id: row._id });
      assert.deepStrictEqual(EJSON.stringify(copy), EJSON.stringify(row), 'Archive conflict. Stopping.');
      const result = settings.deleteOne({ _id: row._id, guildId: row.guildId, updatedAt: row.updatedAt ?? null });
      assert.deepStrictEqual(result.deletedCount, 1, 'Settings changed. Review before retrying.');
    }
    settings.createIndex({ guildId: 1 }, { unique: true, name: 'uniqueQuoteCategoryGuild' });
  }
}
