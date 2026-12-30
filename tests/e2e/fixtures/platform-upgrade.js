// Executed by the disposable Mongo container. No external addresses, accounts or credentials.
const stage = process.env.PLATFORM_STAGE;
const run = process.env.PLATFORM_FIXTURE;
assert(/^nerdhub-e2e-[a-z0-9]+$/.test(run), 'Use tests/e2e/run.sh --platform-upgrade');
const catalog = db.getSiblingDB('NH-Games');
const size = 5000;
const account = '76561198000000001';
const platform = 'PC (Windows)';
const scanCount = () => catalog.system.profile.countDocuments({
  'command.find': 'games', 'command.projection.libraryGameKey': { $exists: true },
});
function legacyHash() {
  const result = catalog.runCommand({ dbHash: 1, collections: ['games', 'memberProfiles'] });
  assert.deepStrictEqual(Object.keys(result.collections).sort(), ['games', 'memberProfiles']);
  assert(/^[0-9a-f]{32}$/.test(result.md5));
  return result.md5;
}

function seed() {
  assert.strictEqual(catalog.getCollectionNames().length, 0, 'Expected a fresh temporary database');
  for (let offset = 0; offset < size; offset += 250) {
    catalog.games.insertMany(Array.from({ length: 250 }, (_, i) => {
      const id = offset + i;
      const source = id === 0 ? 'EGS' : 'GOG.com';
      return {
        name: 'Legacy game ' + id, platformName: platform, librarySource: source, isPlayniteImport: true,
        libraryGameKey: source.length + ':' + source.toUpperCase() + ':copy-' + id,
        ownedBy: { steamId: [account], libraryOwners: [{ steamId: account, platform: source }] },
        PlaytimeByUser: { [account]: { playtime_forever: 87 } },
        detailedDescription: 'Imported metadata. '.repeat(200),
        ...(id === 0 ? {
          ownerLinks: [{ steamId: account, platform: 'PS4' }],
          storefronts: [{ name: 'EGS', productId: 'retained-id', url: 'https://example.invalid/legacy', priority: 4 }],
          manualOwners: [{ name: 'Owner', playtimeMinutes: 77 }], editRevision: NumberLong('4'),
        } : {}),
      };
    }));
  }
  catalog.memberProfiles.insertOne({
    _id: 'fixture-member', revision: NumberLong('3'), displayName: 'Fixture member',
    platforms: {
      discord: { username: '0001.23', url: null }, steam: { username: 'Existing', url: null },
      xbox: { username: 'Console', url: null }, playstation: { username: 'Station', url: null },
      gog: { username: 'Older games', url: null }, plex: { username: null, url: 'https://example.invalid/member' },
    },
  });
  catalog.setProfilingLevel(1, { filter: { 'command.find': 'games' } });
  catalog.platformFixture.insertOne({ _id: run, hash: legacyHash(), reads: 0 });
  print('Prepared ' + size + ' existing imports without a registry.');
}

async function api() {
  const origin = 'http://app:8080';
  const session = await fetch(origin + '/api/session');
  const { csrfToken, loginEnabled } = await session.json();
  assert.strictEqual(loginEnabled, false);
  assert(csrfToken, 'Expected a trusted-network browser session');
  const cookie = session.headers.get('set-cookie').split(';')[0];
  async function call(path, method = 'GET', data) {
    const headers = { Cookie: cookie, 'X-CSRF-TOKEN': csrfToken };
    const multipart = data instanceof FormData;
    if (data && !multipart) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + path, {
      method, headers, body: multipart ? data : JSON.stringify(data),
    });
    const text = await response.text();
    assert(response.ok, method + ' ' + path + ' returned ' + response.status + ' ' + text.slice(0, 300));
    return JSON.parse(text);
  }
  return {
    public: () => call('/api/platforms'),
    admin: () => call('/api/platforms/admin'),
    async save(entries) {
      const preview = await call('/api/platforms/preview', 'POST', { entries, revision: 1 });
      assert.strictEqual(preview.games, entries.length ? 1 : 0);
      assert.strictEqual(preview.compatibility, entries.length ? 1 : 0);
      assert.strictEqual(preview.handles, 0);
      const saved = await call('/api/platforms', 'PUT', { token: preview.token });
      assert.strictEqual(saved.revision, 2);
    },
    async scan() {
      const file = new FormData();
      const csv = [
        'Name,Sources,Game Id,Platforms,Time Played',
        'Legacy game 0,EGS,copy-0,PC (Windows),999',
        'Older export,EGS,older,PC (Windows),123',
        'Repeated row,EGS,older,PC (Windows),123',
      ].join('\n');
      file.set('file', new Blob([csv], { type: 'text/csv' }), 'earlier.csv');
      file.set('scanOnly', 'true');
      const result = await call('/api/Games/playnite', 'POST', file);
      assert.strictEqual(result.rows, 3);
      assert.strictEqual(result.sources, 1);
      assert.strictEqual(result.platforms, 1);
    },
  };
}

function source(directory, name, games, expectedId) {
  const labels = directory.labels.filter(row => row.role === 'source' && row.label === name && row.platform === platform);
  assert.strictEqual(labels.length, 1);
  assert.strictEqual(labels[0].games, games);
  assert.strictEqual(labels[0].entryId, expectedId);
}

async function verify() {
  if (stage === 'seed') return seed();
  if (stage === 'clear' || stage === 'empty') {
    const http = await api();
    if (stage === 'clear') await http.save([]);
    else {
      await http.scan();
      await http.scan();
      source(await http.admin(), 'EGS', 2, null);
    }
    assert.deepStrictEqual(await http.public(), { revision: 2, entries: [] });
    assert.strictEqual(catalog.games.countDocuments(), 0);
    return;
  }

  const fixture = catalog.platformFixture.findOne({ _id: run });
  assert(fixture, 'Missing legacy fixture');
  if (stage === 'resume') {
    // MongoDB retains the profile collection on disk but resets its runtime profiling settings.
    catalog.setProfilingLevel(1, { filter: { 'command.find': 'games' } });
    assert.strictEqual(legacyHash(), fixture.hash);
    assert.strictEqual(scanCount(), fixture.reads);
    return;
  }
  if (stage === 'mark-upgrade') {
    // Simulate an installation saved before hardware families, mobile host mappings
    // and the collection marker. Keep both the active revision and its undo data.
    const registry = catalog.platforms.findOne({ _id: 'registry' });
    const legacy = entries => entries.filter(entry => !['ios', 'android', 'riot'].includes(entry._id)).map(entry => {
      delete entry.availabilityGroup;
      delete entry.icon;
      if (entry._id === 'ubisoft') entry.showOnProfile = false;
      if (['googleplay', 'appstore'].includes(entry._id)) {
        entry.domains = [];
        entry.rules = [];
      }
      return entry;
    });
    const result = catalog.platforms.updateOne({ _id: 'registry', revision: 2, collected: true },
      { $unset: { collected: '', availabilityConfigured: '', profileFieldsConfigured: '' },
        $set: { entries: legacy(registry.entries), previous: legacy(registry.previous) } });
    assert.strictEqual(result.modifiedCount, 1);
    return;
  }
  if (stage === 'previous') {
    const response = await fetch('http://app:8080/api/platforms');
    assert.strictEqual(response.status, 404, 'Expected a pre-registry version of NerdHub');
    assert.strictEqual(catalog.platforms.countDocuments(), 0);
  } else {
    assert(['migrate', 'restart', 'upgrade'].includes(stage));
    const reads = scanCount() - fixture.reads;
    assert.strictEqual(reads, stage === 'restart' ? 0 : 1, 'Unexpected number of startup collection scans');
    const saved = catalog.platforms.findOne({ _id: 'registry' });
    assert.strictEqual(saved.collected, true);
    assert.strictEqual(saved.availabilityConfigured, true);
    assert.strictEqual(saved.profileFieldsConfigured, true);
    for (const entries of [saved.entries, saved.previous].filter(Boolean)) {
      for (const id of ['ubisoft', 'riot']) {
        assert.strictEqual(entries.filter(entry => entry._id === id && entry.showOnProfile).length, 1);
      }
    }
    const http = await api();
    const started = Date.now();
    const before = await http.admin();
    const elapsed = Date.now() - started;
    const imported = size * 2 + 2;
    const observations = catalog.platformObservations.countDocuments();
    print(stage + ' startup collection scans ' + reads + ', observations ' + observations + ', admin load ' + elapsed + 'ms');
    assert.strictEqual(observations, imported + (stage === 'upgrade' ? 2 : 0));
    source(before, 'GOG.com', size - 1, 'gog');
    const revision = stage === 'upgrade' ? 3 : 2;
    const android = before.entries.find(entry => entry.id === 'googleplay');
    assert.strictEqual(android.availabilityGroup, 'Android');
    assert.strictEqual(android.icon, 'android');
    assert.strictEqual(android.group, 'Mobile');
    assert(android.domains.includes('play.google.com'));
    assert.strictEqual(before.entries.filter(entry => entry.id === 'android').length, 1);
    assert.strictEqual(before.entries.filter(entry => entry.id === 'ios').length, 1);
    if (stage === 'migrate') {
      assert.strictEqual(before.revision, 1);
      source(before, 'EGS', 1, 'epic');
      for (const key of Object.keys(catalog.memberProfiles.findOne({ _id: 'fixture-member' }).platforms)) {
        assert(before.entries.some(entry => entry.id === key && entry.showOnProfile));
      }
      const query = catalog.system.profile.findOne({
        'command.find': 'games', 'command.projection.libraryGameKey': { $exists: true },
      });
      for (const field of ['manualCover', 'manualPortrait', 'detailedDescription', 'providerDefaults']) {
        assert(!Object.hasOwn(query.command.projection, field), 'Unexpected startup field ' + field);
      }
      await http.save(before.entries.map(entry => entry.id !== 'epic' ? entry :
        { ...entry, aliases: entry.aliases.filter(alias => alias !== 'EGS'), availabilityGroup: null, icon: null }));
    } else {
      assert.strictEqual(before.revision, revision);
      if (stage === 'upgrade') {
        assert.strictEqual(before.canUndo, true);
        const previous = saved.previous.find(entry => entry._id === 'epic');
        assert(previous.aliases.includes('EGS'));
        assert.strictEqual(previous.availabilityGroup, 'PC');
      }
      source(before, 'EGS', stage === 'restart' ? 1 : 2, null);
      await http.scan();
      await http.scan();
      source(await http.admin(), 'EGS', 2, null);
      assert.strictEqual(catalog.platformObservations.countDocuments(), imported + 2);
    }
    const current = await http.public();
    assert.strictEqual(current.revision, revision);
    const epic = current.entries.find(entry => entry.id === 'epic');
    assert(!epic.aliases.includes('EGS'));
    assert.strictEqual(epic.availabilityGroup, stage === 'upgrade' ? 'PC' : null);
    assert.strictEqual(epic.icon, stage === 'upgrade' ? 'pc' : null);
  }
  assert.strictEqual(legacyHash(), fixture.hash, 'An existing game, playtime, ownership or profile record changed');
  catalog.platformFixture.updateOne({ _id: run }, { $set: { reads: scanCount() } });
}

verify().then(() => print('Verified ' + stage)).catch(error => {
  print(error.stack);
  quit(1);
});
