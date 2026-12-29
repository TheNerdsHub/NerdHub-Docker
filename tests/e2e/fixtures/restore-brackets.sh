#!/usr/bin/env bash
# Called only in the network-disabled restore drill. The source stays read-only.
set -euo pipefail
target=(mongosh --quiet --port 27118)
migrate=("${target[@]}" --file /maintenance/bracket-identity.js)
issuer=https://fixture.invalid

"${migrate[@]}"
if NERDHUB_BRACKET_APPLY=yes "${migrate[@]}" >/dev/null 2>&1; then
    echo 'Migration accepted a missing issuer.' >&2
    exit 1
fi
NERDHUB_BRACKET_LEGACY_ISSUER=$issuer "${migrate[@]}"
"${target[@]}" --eval '
    const picks = db.getSiblingDB("NH-Games").bracketPicks;
    assert.deepStrictEqual(picks.countDocuments(), 4);
    assert.deepStrictEqual(picks.countDocuments({ _id: /:user:/ }), 2);
    picks.insertOne({ _id: "0123456789abcdef01234567:member:b49d92e6824ca4d691dbfe6b43b42b260bef72ec70deea1d5d210a68635f0368",
        revision: 99, winners: ["B"] });'
if NERDHUB_BRACKET_LEGACY_ISSUER=$issuer NERDHUB_BRACKET_APPLY=yes "${migrate[@]}" >/dev/null 2>&1; then
    echo 'Migration accepted conflicting sheets.' >&2
    exit 1
fi
# A mismatch aborts before any changes. Simulate a verified copy left behind
# if the process was interrupted between inserting it and deleting its source.
"${target[@]}" --eval '
    const picks = db.getSiblingDB("NH-Games").bracketPicks;
    assert.deepStrictEqual(picks.countDocuments(), 5);
    assert.deepStrictEqual(picks.countDocuments({ _id: /:user:/ }), 2);
    const existing = picks.findOne({ revision: 99 });
    assert.deepStrictEqual(EJSON.stringify(existing.winners), EJSON.stringify(["B"]));
    const source = picks.findOne({ _id: /:user:with:colon$/ });
    picks.replaceOne({ _id: existing._id }, { ...source, _id: existing._id });'
for attempt in 1 2; do
    NERDHUB_BRACKET_LEGACY_ISSUER=$issuer NERDHUB_BRACKET_APPLY=yes "${migrate[@]}"
done
"${target[@]}" --eval '
    const source = new Mongo("127.0.0.1:27117").getDB("NH-Games").bracketPicks;
    const target = db.getSiblingDB("NH-Games").bracketPicks;
    const expected = {
        "endpoint-test-member": "02045983c4f46b4f8a8552ad9c8198584f254efaec675e6116b916a0b74b2b60",
        "with:colon": "b49d92e6824ca4d691dbfe6b43b42b260bef72ec70deea1d5d210a68635f0368"
    };
    assert.deepStrictEqual(target.countDocuments(), source.countDocuments());
    assert.deepStrictEqual(target.countDocuments({ _id: /:user:/ }), 0);
    const bson = value => EJSON.stringify(value, { relaxed: false });
    for (const row of source.find({})) {
        const id = row._id.replace(/:user:(.+)$/, (_, subject) => ":member:" + expected[subject]);
        assert.deepStrictEqual(bson(target.findOne({ _id: id })), bson({ ...row, _id: id }));
    }'
echo 'Bracket migration preserved each sheet once, including browser and other issuer picks.'
