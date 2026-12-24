const catalog = db.getSiblingDB('NH-Games');
const queries = catalog.system.profile.find({ 'command.aggregate': 'games' }).toArray();
catalog.setProfilingLevel(0);
const plans = new Map();
for (const entry of queries) {
  const pipeline = entry.command.pipeline;
  if (!pipeline || !pipeline.some(stage => stage.$sort)) continue;
  const key = [entry.planSummary, JSON.stringify(pipeline).length].join('-');
  if (plans.has(key)) continue;
  plans.set(key, {
    examined: entry.docsExamined, indexKeys: entry.keysExamined, sort: entry.hasSortStage,
    explain: catalog.games.explain('executionStats').aggregate(pipeline),
  });
}
print(EJSON.stringify([...plans.values()]));
