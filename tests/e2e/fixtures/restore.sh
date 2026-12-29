#!/usr/bin/env bash
# Runs only inside the network-disabled disposable restore service. There is
# deliberately no connection string, host bind mount for data, or --drop flag.
set -euo pipefail
data=$(mktemp -d)
mkdir "$data/source" "$data/target"
for port in 27117 27118; do
    path=source
    if [[ $port == 27118 ]]; then path=target; fi
    mongod --dbpath "$data/$path" --bind_ip 127.0.0.1 --port "$port" \
        --wiredTigerCacheSizeGB 0.25 --logpath "$data/$path.log" --fork
done
mongosh --quiet --port 27117 --file /drill/seed.js --file /drill/restore-seed.js
mongodump --port 27117 --archive="$data/recovery.gz" --gzip --quiet
mongorestore --port 27118 --archive="$data/recovery.gz" --gzip --stopOnError --quiet \
   --nsInclude='NH-Games.*' --nsInclude='NH-Quotes.*'
mongosh --quiet --port 27118 --file /drill/restore-verify.js
bash /drill/restore-brackets.sh
if [[ -f /maintenance/quote-categories.js ]]; then
    mongosh --quiet --port 27118 --file /maintenance/quote-categories.js
    mongosh --quiet --port 27118 --eval 'assert.deepStrictEqual(db.getSiblingDB("NH-Quotes").getCollection("quote-categories").countDocuments(), 2)'
    for attempt in 1 2; do
        NERDHUB_CATEGORY_APPLY=yes mongosh --quiet --port 27118 --file /maintenance/quote-categories.js
    done
    mongosh --quiet --port 27118 --eval '
        const quotes=db.getSiblingDB("NH-Quotes"), settings=quotes.getCollection("quote-categories");
        assert.deepStrictEqual(settings.countDocuments(), 1);
        assert.deepStrictEqual(settings.findOne().categoryId, "newer");
        assert.deepStrictEqual(quotes.getCollection("quote-category-archive").countDocuments(), 1);
        assert(settings.getIndexes().some(i => i.unique && i.key.guildId === 1));'
fi
mongosh --quiet --port 27118 --file /maintenance/profile-rollback.js
mongosh --quiet --port 27118 --eval '
    assert(db.getSiblingDB("NH-Games").memberProfiles.findOne().platforms.steam.shared);'
for attempt in 1 2; do
    NERDHUB_PROFILE_ROLLBACK=yes mongosh --quiet --port 27118 --file /maintenance/profile-rollback.js
done
mongosh --quiet --port 27118 --eval '
    const source=new Mongo("127.0.0.1:27117").getDB("NH-Games"), target=db.getSiblingDB("NH-Games");
    const profile=target.memberProfiles.findOne();
    assert.deepStrictEqual(profile.revision.toString(), "3");
    assert.deepStrictEqual(EJSON.stringify(profile.platforms), EJSON.stringify({ steam: { username: "Example" }, discord: { username: "Private" },
        "legacy-platform": { url: "https://example.test" } }));
    for (const name of ["memberConnections", "UserMappings", "priceWatches"]) {
        const rows=database=>EJSON.stringify(database.getCollection(name).find({}).sort({ _id: 1 }).toArray(), { relaxed: false });
        assert.deepStrictEqual(rows(source), rows(target));
    }
    assert(target.memberConnections.getIndexes().some(index=>index.unique && index.sparse && index.key.ownershipKeys === 1));'
echo 'Restore drill passed with two separate databases and verified indexes.'
