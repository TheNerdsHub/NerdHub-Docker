// Direct BSON inspection after the bot retried the original message.
{
  const archive = db.getSiblingDB('NH-Quotes');
  const guildId = '200000000000000585';
  const original = 'Alex: "Ready?"\nJo: "Yes, Alex!"';
  const records = archive.quotes.find({ guildId }).sort({ messageId: 1 }).toArray();
  assert.deepStrictEqual(records.length, 2);
  const [corrected, other] = records;
  assert.deepStrictEqual(corrected.messageId, '300000000000000585');
  assert.deepStrictEqual(corrected.channelId, '400000000000000585');
  assert.deepStrictEqual(corrected.channelName, 'raw-check');
  assert.deepStrictEqual(corrected.discordUserId, '100000000000000585');
  assert.deepStrictEqual(corrected.submitter, 'Fixture logger');
  assert.deepStrictEqual(corrected.timestamp.toISOString(), '2024-02-01T00:00:00.000Z');
  assert(!corrected.archived);
  assert.deepStrictEqual(EJSON.stringify(corrected.quotedPersons), '["Sam","Jo"]');
  assert.deepStrictEqual(corrected.quoteText, 'Sam: "Ready?"\nJo: "Yes, Alex!"');
  assert.deepStrictEqual(corrected.speakerRevision.toString(), '1');
  assert.deepStrictEqual(corrected.speakerHistory.length, 1);
  const change = corrected.speakerHistory[0];
  assert.deepStrictEqual(change.actor, 'fixture-admin');
  assert(change.at.getTime() >= corrected.ingestedAt.getTime());
  assert.deepStrictEqual(change.revision.toString(), '0');
  assert.deepStrictEqual(change.previousText, original);
  assert.deepStrictEqual(EJSON.stringify(change.previousPersons), '["Alex","Jo"]');
  assert.deepStrictEqual(EJSON.stringify(other.quotedPersons), '["Alex","Storage Alias","Storage Target"]');
  assert.deepStrictEqual(other.quoteText, original);
  assert(!other.speakerHistory && !other.speakerRevision);
  assert(!archive.getCollection('speaker-aliases').findOne({ 'rules.source': 'Storage Alias' }));
  print('Verified stored speakers, dialogue, actor and history after alias undo and Discord reimport.');
}
