import assert from 'node:assert/strict';
import test from 'node:test';
import { reactive, ref } from 'vue';
import { importLegacyData, inspectLegacyData } from '../src/legacy.js';

function makeBackup(activityCount = 27) {
  const games = Array.from({ length: 5 }, (_, index) => ({
    id: `game-${index}`,
    name: `Game ${index}`,
    customGameField: `game-extra-${index}`
  }));
  const activities = Object.fromEntries(
    games.map(game => [game.id, []])
  );
  for (let index = 0; index < activityCount; index++) {
    const game = games[index % games.length];
    activities[game.id].push({
      id: `activity-${index}`,
      title: `Activity ${index}`,
      modules: [{ id: `module-${index}`, customModuleField: 'preserved' }],
      customActivityField: { keep: true }
    });
  }
  return {
    games,
    activities,
    gameTags: { 'game-0': ['legacy-tag'] },
    customTopLevelField: 'preserved'
  };
}

function makeMemoryStore(initialRoot, initialActivities) {
  const stores = new Map([
    ['meta', new Map([['root', structuredClone(initialRoot)]])],
    ['activities', new Map(
      Object.entries(structuredClone(initialActivities))
    )],
    ['assets', new Map()]
  ]);
  return {
    stores,
    listActivityIds: async store => [...stores.get(store).keys()],
    writeBatch: async entries => {
      const updates = entries.map(([store, key, value, operation]) => ({
        store,
        key,
        value: structuredClone(value),
        operation
      }));
      for (const entry of updates) {
        const target = stores.get(entry.store);
        if (entry.operation === 'delete') target.delete(entry.key);
        else target.set(entry.key, entry.value);
      }
    }
  };
}

const originalRoot = {
  games: [{ id: 'existing', name: 'Existing game' }],
  tags: { existing: ['test'] },
  gameTags: { existing: ['test'] }
};
const originalActivities = {
  existing: [{ id: 'existing-activity', title: 'Keep me' }]
};

test('imports a Vue-proxied preview after its explicit confirmation step', async () => {
  const backup = makeBackup();
  const preview = ref({ data: backup, ...inspectLegacyData(backup) });
  const store = makeMemoryStore(originalRoot, originalActivities);
  let snapshot;

  const result = await importLegacyData({
    input: preview.value.data,
    currentRoot: reactive(originalRoot),
    createSnapshot: async () => {
      snapshot = {
        root: structuredClone(originalRoot),
        activities: structuredClone(originalActivities)
      };
    },
    listActivityIds: store.listActivityIds,
    writeBatch: store.writeBatch
  });

  assert.equal(result.report.activityCount, 27);
  assert.equal(
    Object.values(result.importedActivities).flat().length,
    27
  );
  assert.equal(result.importedRoot.customTopLevelField, 'preserved');
  assert.equal(result.importedActivities['game-0'][0].modules[0].customModuleField, 'preserved');
  assert.deepEqual(snapshot.activities, originalActivities);
});

test('a failed atomic data commit leaves the original activities untouched', async () => {
  const store = makeMemoryStore(originalRoot, originalActivities);
  const rejectDataCommit = async entries => {
    if (entries.some(([table]) => table === 'meta')) {
      throw new Error('simulated IndexedDB transaction failure');
    }
    await store.writeBatch(entries);
  };

  await assert.rejects(
    importLegacyData({
      input: makeBackup(),
      currentRoot: reactive(originalRoot),
      createSnapshot: async () => {},
      listActivityIds: store.listActivityIds,
      writeBatch: rejectDataCommit
    }),
    /simulated IndexedDB transaction failure/
  );

  assert.deepEqual(
    Object.fromEntries(store.stores.get('activities')),
    originalActivities
  );
  assert.deepEqual(store.stores.get('meta').get('root'), originalRoot);
});

test('assets staged before preparation failure are deleted and not applied', async () => {
  const store = makeMemoryStore(originalRoot, originalActivities);
  store.stores.get('assets').set('img_staged', new Blob(['image']));

  await assert.rejects(
    importLegacyData({
      input: makeBackup(),
      currentRoot: reactive(originalRoot),
      createSnapshot: async () => {},
      prepare: async (_input, _onProgress, { onAssetStaged }) => {
        onAssetStaged('img_staged');
        throw new Error('simulated later image failure');
      },
      listActivityIds: store.listActivityIds,
      writeBatch: store.writeBatch
    }),
    /simulated later image failure/
  );

  assert.equal(store.stores.get('assets').has('img_staged'), false);
  assert.deepEqual(
    Object.fromEntries(store.stores.get('activities')),
    originalActivities
  );
});

test('successfully persisted migration data can be read back after a reload', async () => {
  const store = makeMemoryStore(originalRoot, originalActivities);
  const backup = makeBackup();

  await importLegacyData({
    input: backup,
    currentRoot: reactive(originalRoot),
    createSnapshot: async () => {},
    listActivityIds: store.listActivityIds,
    writeBatch: store.writeBatch
  });

  const reloadedRoot = store.stores.get('meta').get('root');
  const reloadedActivities = Object.fromEntries(
    [...store.stores.get('activities')].filter(([id]) =>
      reloadedRoot.games.some(game => game.id === id)
    )
  );
  assert.equal(
    Object.values(reloadedActivities).flat().length,
    27
  );
  assert.equal(
    reloadedActivities['game-4'].at(-1).customActivityField.keep,
    true
  );
  assert.deepEqual(reloadedRoot.gameTags, backup.gameTags);
});
