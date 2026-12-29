// Compatibility step for a rollback to an API that cannot read visibility flags.
// Pause writers and verify a full backup first. The default is a read-only count.
// Do not change account mappings, verification history, profile IDs or handles.
{
  const apply = process.env.NERDHUB_PROFILE_ROLLBACK === 'yes';
  const profiles = db.getSiblingDB('NH-Games').memberProfiles;
  let count = 0;
  let flags = 0;
  for (const profile of profiles.find({}, { revision: 1, platforms: 1 })) {
    const unset = {};
    for (const [key, value] of Object.entries(profile.platforms ?? {})) {
      if (!Object.hasOwn(value ?? {}, 'shared')) continue;
      if (!/^[a-z][a-z0-9-]{0,47}$/.test(key)) throw new Error('Review invalid profile platform IDs before continuing.');
      unset['platforms.' + key + '.shared'] = '';
      flags++;
    }
    if (!Object.keys(unset).length) continue;
    count++;
    if (apply) {
      const result = profiles.updateOne(
        { _id: profile._id, revision: profile.revision, platforms: profile.platforms },
        { $unset: unset, $inc: { revision: NumberLong('1') } },
      );
      assert.deepStrictEqual(result.modifiedCount, 1, 'A profile changed. Pause writes and review before retrying.');
    }
  }
  print((apply ? 'Removed' : 'Dry run found') + ' visibility flags ' + flags + ' across profiles ' + count + '.');
}
