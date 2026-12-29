// Seed after the browser runs so a full-size run cannot affect other tests.
{
  const common = {
    guildId: '200000000000000593', channelId: '400000000000000593', channelName: 'bulk-check',
    discordUserId: '100000000000000593', submitter: 'Bulk logger', timestamp: new Date('2024-04-03T12:00:00Z'),
    quoteText: 'Me: "Again?"\nCharlie: "Yes, Me!"', quotedPersons: ['Me', 'Charlie'],
  };
  const batch = Array.from({ length: 3301 }, (_, index) => ({
    ...common, messageId: '30000000000001' + String(index).padStart(4, '0'),
  }));
  batch.push({ ...common, messageId: '300000000000020000', archived: true },
    { ...common, messageId: '300000000000020001', quotedPersons: ['me', 'Charlie'] });
  db.getSiblingDB('NH-Quotes').quotes.insertMany(batch);
}
