// Run with mongosh while all writers are paused. See the Backend guide
// docs/bracket-identity.md. Never infer an old issuer from the current provider.
{
  const apply = process.env.NERDHUB_BRACKET_APPLY === 'yes';
  const issuer = process.env.NERDHUB_BRACKET_LEGACY_ISSUER;
  const sheets = db.getSiblingDB('NH-Games').bracketPicks;
  const legacy = { _id: /^[^:]+:user:/ };
  if (!issuer) {
    if (apply) throw new Error('Verify the single legacy issuer and supply NERDHUB_BRACKET_LEGACY_ISSUER first.');
    print('Read-only inventory. Unverified bracket sheets: ' + sheets.countDocuments(legacy) + '.');
  } else {
    const { URL } = require('url');
    let url;
    try { url = new URL(issuer); } catch {}
    if (!url || !issuer.startsWith('https://') || /[\s?#\\]/.test(issuer) || url.username || url.password) {
      throw new Error('Supply the exact HTTPS legacy issuer without credentials, whitespace, query or fragment.');
    }
    const { createHash } = require('crypto');
    const destination = row => {
      const match = /^([0-9a-f]{24}):user:(.+)$/s.exec(row._id);
      if (!match || !match[2].trim()) throw new Error('Unexpected legacy bracket ID or subject. Review before retrying.');
      // MemberKey.For uses the unmodified issuer's UTF-16 length, then hashes UTF-8.
      const key = createHash('sha256').update(issuer.length + ':' + issuer + match[2], 'utf8').digest('hex');
      return { ...row, _id: match[1] + ':member:' + key };
    };
    const bson = row => EJSON.stringify(row, { relaxed: false });

    // Check all targets before the first write. A matching copy may remain
    // from an interrupted run. A different sheet must never be overwritten.
    let count = 0;
    let copies = 0;
    for (const row of sheets.find(legacy)) {
      const next = destination(row);
      const existing = sheets.findOne({ _id: next._id });
      if (existing) {
        if (bson(existing) !== bson(next)) throw new Error('Conflicting bracket sheets. Review before retrying.');
        copies++;
      }
      count++;
    }
    print((apply ? 'Applying' : 'Dry run') + '. Legacy sheets: ' + count + ', identical copies: ' + copies + '.');
    if (apply) {
      for (const row of sheets.find(legacy).sort({ _id: 1 })) {
        const next = destination(row);
        if (!sheets.findOne({ _id: next._id })) sheets.insertOne(next);
        if (bson(sheets.findOne({ _id: next._id })) !== bson(next)) throw new Error('Could not verify the replacement sheet.');
        const removed = sheets.deleteOne({ _id: row._id, revision: row.revision, winners: row.winners, displayName: row.displayName ?? null });
        if (removed.deletedCount !== 1) throw new Error('A source sheet changed. Keep writers paused and review.');
      }
      if (sheets.countDocuments(legacy)) throw new Error('Legacy sheets remain. Keep writers paused and review.');
    }
  }
}
