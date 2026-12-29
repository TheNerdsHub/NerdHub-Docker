// The same two entrants before and after an operator verifies the original issuer.
{
  const catalog = db.getSiblingDB('NH-Games');
  const pending = '100000000000000000000001';
  const migrated = '100000000000000000000002';
  const bracket = { size: 2, teams: ['North', 'South'], rounds: ['Final'], revision: 1,
    pickDeadline: new Date('2024-01-01T00:00:00Z'), winners: ['North'] };
  catalog.brackets.insertMany([
    { ...bracket, _id: pending, name: 'Earlier predictions' },
    { ...bracket, _id: migrated, name: 'Verified predictions' },
  ]);
  const sheet = { revision: 4, displayName: 'Earlier player', winners: ['North'] };
  catalog.bracketPicks.insertMany([
    { ...sheet, _id: pending + ':user:fixture-member' },
    { ...sheet, _id: migrated + ':member:2cfa498f1382c2e4d9354e6b6a87a53c125cfb94750014b8580cebcf11e7f520' },
    ...[pending, migrated].map(id => ({ _id: id + ':browser:1234567890abcdef1234567890abcdef',
      revision: 2, displayName: 'Browser player', winners: ['South'] })),
  ]);
}
