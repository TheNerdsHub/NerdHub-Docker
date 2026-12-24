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
echo 'Restore drill passed with two separate databases and verified indexes.'
