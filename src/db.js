import { cloneData } from './data-clone.js';

const DB_NAME = 'GamerTimelineDB_v4';
let dbPromise;

export function openDB() {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);

    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of ['meta', 'activities', 'assets', 'snapshots']) {
        if (!db.objectStoreNames.contains(name)) {
          db.createObjectStore(name);
        }
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  return dbPromise;
}

export async function dbGet(store, key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const request = tx.objectStore(store).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function dbSet(store, key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readwrite');
    tx.objectStore(store).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function dbBatch(entries) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const stores = [...new Set(entries.map(([store]) => store))];
    const tx = db.transaction(stores, 'readwrite');
    for (const [store, key, value, operation] of entries) {
      if (operation === 'delete') tx.objectStore(store).delete(key);
      else tx.objectStore(store).put(value, key);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('本机数据写入已中止'));
  });
}

export async function dbKeys(store) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, 'readonly');
    const request = tx.objectStore(store).getAllKeys();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function saveSnapshot(data, reason) {
  const id = `${new Date().toISOString()}_${crypto.randomUUID()}`;
  await dbSet('snapshots', id, {
    reason,
    createdAt: new Date().toISOString(),
    data: cloneData(data)
  });
  return id;
}

export async function listSnapshots() {
  const keys = await dbKeys('snapshots');
  const results = await Promise.all(
    keys.map(async id => ({ id, ...(await dbGet('snapshots', id)) }))
  );
  return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function imageToBlob(file, maxSide = 1400) {
  if (!file?.type?.startsWith('image/')) {
    throw new Error('请选择图片文件');
  }
  if (file.size > 25 * 1024 * 1024) {
    throw new Error('图片不能超过 25MB');
  }

  const bitmap = await createImageBitmap(file);
  try {
    const ratio = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * ratio));
    const height = Math.max(1, Math.round(bitmap.height * ratio));

    if (width * height > 12_000_000) {
      throw new Error('图片像素过大，请先缩小原图');
    }

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法处理这张图片');
    context.drawImage(bitmap, 0, 0, width, height);

    return await new Promise((resolve, reject) => {
      canvas.toBlob(
        blob => blob ? resolve(blob) : reject(new Error('图片处理失败')),
        'image/jpeg',
        0.82
      );
    });
  } finally {
    bitmap.close();
  }
}

export async function storeImage(fileOrBlob) {
  const blob = await imageToBlob(fileOrBlob);
  const id = `img_${crypto.randomUUID()}`;
  await dbSet('assets', id, blob);
  return id;
}

export async function migrateLegacyImage(value) {
  if (typeof value !== 'string' || !value.startsWith('data:image/')) {
    return value || '';
  }
  const blob = await (await fetch(value)).blob();
  return storeImage(blob);
}

function safeJSON(value, fallback) {
  try {
    return JSON.parse(value) ?? fallback;
  } catch {
    return fallback;
  }
}

async function readOldIDB(key) {
  return new Promise(resolve => {
    const request = indexedDB.open('GamerTimelineDB_v2');

    request.onerror = () => resolve(null);
    request.onsuccess = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('store')) {
        db.close();
        resolve(null);
        return;
      }

      const tx = db.transaction('store', 'readonly');
      const get = tx.objectStore('store').get(key);
      get.onsuccess = () => {
        resolve(get.result || null);
        db.close();
      };
      get.onerror = () => {
        resolve(null);
        db.close();
      };
    };
  });
}

export async function migrateLegacy(defaultGames, defaultTags) {
  const existing = await dbGet('meta', 'root');
  if (existing) return existing;

  const oldGames = await readOldIDB('app_games');
  const oldActivities = await readOldIDB('app_activities');
  const oldTags = await readOldIDB('app_tags');

  const games = cloneData(
    oldGames || safeJSON(localStorage.getItem('gh_games'), defaultGames)
  );
  const activities = cloneData(
    oldActivities || safeJSON(localStorage.getItem('gh_activities'), {})
  );
  const tags = cloneData(
    oldTags || safeJSON(localStorage.getItem('gh_game_tags'), defaultTags)
  );

  for (const game of games) {
    game.cover = await migrateLegacyImage(game.cover);
  }

  for (const list of Object.values(activities)) {
    for (const act of list) {
      act.bannerUrl = await migrateLegacyImage(act.bannerUrl);
      delete act.isExpanded;

      for (const mod of act.modules || []) {
        mod.bgImage = await migrateLegacyImage(mod.bgImage);
        delete mod.cachedImg;

        for (const item of mod.items || []) {
          item.imgUrl = await migrateLegacyImage(item.imgUrl);
        }

        for (const image of [
          ...(mod.charImages || []),
          ...(mod.sceneImages || [])
        ]) {
          image.url = await migrateLegacyImage(image.url);
        }
      }
    }
  }

  const root = {
    schemaVersion: 2,
    updatedAt: new Date().toISOString(),
    games,
    tags,
    assetPaths: {},
    syncBase: null,
    syncSha: null
  };

  for (const [gameId, list] of Object.entries(activities)) {
    await dbSet('activities', gameId, list);
  }
  await dbSet('meta', 'root', root);

  return root;
}
