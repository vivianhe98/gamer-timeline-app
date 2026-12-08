import assert from 'node:assert/strict';
import test from 'node:test';
import {
  conflictForRemote,
  downloadRemoteAssets,
  fetchRemote,
  imageIdsIn,
  pushWithAssets,
  threeWayMerge,
  uploadAsset
} from '../src/sync.js';

const TOKEN = 'mock-token-never-persist';

function response(body, status = 200, headers = {}) {
  return new Response(
    body === null ? null : JSON.stringify(body),
    { status, headers }
  );
}

function makeSyncData(assetCount) {
  const assetIds = Array.from({ length: assetCount }, (_, index) =>
    `img_${String(index).padStart(4, '0')}`
  );
  return {
    schemaVersion: 2,
    updatedAt: '2026-12-08T00:00:00.000Z',
    games: [{ id: 'game-1', name: 'Mock game', cover: assetIds[0] }],
    activities: {
      'game-1': assetIds.map((id, index) => ({
        id: `activity-${index}`,
        title: `Activity ${index}`,
        bannerUrl: id
      }))
    },
    tags: {},
    assetPaths: {}
  };
}

function installFetch(handler) {
  const original = globalThis.fetch;
  globalThis.fetch = handler;
  return () => {
    globalThis.fetch = original;
  };
}

test('first push to an empty repository uploads all 1017 assets before its data file', async () => {
  const data = makeSyncData(1017);
  const assetFiles = new Map();
  const progress = [];
  let documentWrites = 0;
  let retried = false;
  const restoreFetch = installFetch(async (url, options = {}) => {
    const parsedUrl = new URL(url);
    const path = parsedUrl.pathname.split('/contents/')[1];
    const method = options.method || 'GET';
    assert.equal(options.headers.Authorization, `Bearer ${TOKEN}`);

    if (path === 'game_timeline_data.json' && method === 'GET') {
      return response(null, 404);
    }

    if (path.startsWith('assets/') && method === 'GET') {
      return response(null, 404);
    }

    if (path.startsWith('assets/') && method === 'PUT') {
      if (path === 'assets/img_0500.jpg' && !retried) {
        retried = true;
        return response(
          { message: 'API rate limit exceeded' },
          429,
          { 'Retry-After': '0' }
        );
      }
      const body = JSON.parse(options.body);
      assetFiles.set(path, body.content);
      return response({ content: { sha: `asset-sha-${assetFiles.size}` } });
    }

    if (path === 'game_timeline_data.json' && method === 'PUT') {
      documentWrites++;
      const body = JSON.parse(options.body);
      const decoded = new TextDecoder().decode(
        Uint8Array.from(atob(body.content), character => character.charCodeAt(0))
      );
      const uploadedData = JSON.parse(decoded);
      assert.equal(uploadedData.assetPaths && Object.keys(uploadedData.assetPaths).length, 1017);
      assert.equal(decoded.includes(TOKEN), false);
      return response({ content: { sha: 'mock-document-sha' } });
    }

    throw new Error(`Unexpected mock request: ${method} ${path}`);
  });

  try {
    const empty = await fetchRemote('mock-owner/mock-data', TOKEN);
    assert.equal(empty.sha, null);
    assert.equal(empty.data, null);

    const result = await pushWithAssets({
      repo: 'mock-owner/mock-data',
      token: TOKEN,
      data,
      assetIds: imageIdsIn(data),
      loadAsset: async () => new Blob(['mock-image'], { type: 'image/jpeg' }),
      expectedSha: empty.sha,
      onProgress: done => progress.push(done)
    });

    assert.equal(result.sha, 'mock-document-sha');
    assert.equal(assetFiles.size, 1017);
    assert.equal(retried, true);
    assert.equal(documentWrites, 1);
    assert.equal(progress.length, 1017);
    assert.equal(progress[0], 1);
    assert.equal(progress.at(-1), 1017);
  } finally {
    restoreFetch();
  }
});

test('an image upload failure aborts before the data document is committed', async () => {
  const data = makeSyncData(3);
  const assetFiles = new Map();
  let documentWrites = 0;
  let progressCount = 0;
  const restoreFetch = installFetch(async (url, options = {}) => {
    const path = new URL(url).pathname.split('/contents/')[1];
    const method = options.method || 'GET';
    if (path.startsWith('assets/') && method === 'GET') return response(null, 404);
    if (path === 'assets/img_0001.jpg' && method === 'PUT') {
      return response({ message: 'simulated storage error' }, 500);
    }
    if (path.startsWith('assets/') && method === 'PUT') {
      assetFiles.set(path, JSON.parse(options.body).content);
      return response({ content: { sha: 'asset-sha' } });
    }
    if (path === 'game_timeline_data.json' && method === 'PUT') {
      documentWrites++;
      return response({ content: { sha: 'unexpected' } });
    }
    throw new Error(`Unexpected mock request: ${method} ${path}`);
  });

  try {
    await assert.rejects(
      pushWithAssets({
        repo: 'mock-owner/mock-data',
        token: TOKEN,
        data,
        assetIds: imageIdsIn(data),
        loadAsset: async () => new Blob(['mock-image'], { type: 'image/jpeg' }),
        onProgress: () => progressCount++
      }),
      /图片 2\/3.*已完成 1\/3 张，数据文件尚未提交.*GitHub 500/
    );
    assert.equal(documentWrites, 0);
    assert.equal(assetFiles.size, 1);
    assert.equal(progressCount, 1);
  } finally {
    restoreFetch();
  }
});

test('rate-limit retries are bounded and respect Retry-After', async () => {
  let requestCount = 0;
  const restoreFetch = installFetch(async (_url, options = {}) => {
    if (options.method !== 'PUT') return response(null, 404);
    requestCount++;
    return response(
      { message: 'API rate limit exceeded' },
      429,
      { 'Retry-After': '0' }
    );
  });

  try {
    await assert.rejects(
      uploadAsset(
        'mock-owner/mock-data',
        TOKEN,
        'img_limited',
        new Blob(['mock-image'], { type: 'image/jpeg' })
      ),
      /触发 API 限流，已重试 3 次/
    );
    assert.equal(requestCount, 4);
  } finally {
    restoreFetch();
  }
});

test('primary GitHub rate-limit 403 is retried using the reset header', async () => {
  let putCount = 0;
  const restoreFetch = installFetch(async (_url, options = {}) => {
    if (options.method !== 'PUT') return response(null, 404);
    putCount++;
    if (putCount === 1) {
      return response(
        { message: 'API rate limit exceeded' },
        403,
        {
          'X-RateLimit-Remaining': '0',
          'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000))
        }
      );
    }
    return response({ content: { sha: 'asset-after-limit' } });
  });

  try {
    const path = await uploadAsset(
      'mock-owner/mock-data',
      TOKEN,
      'img_primary_limited',
      new Blob(['mock-image'], { type: 'image/jpeg' })
    );
    assert.equal(path, 'assets/img_primary_limited.jpg');
    assert.equal(putCount, 2);
  } finally {
    restoreFetch();
  }
});

test('existing immutable assets are reused if equal and never overwritten if different', async () => {
  const image = new Blob(['existing-image'], { type: 'image/jpeg' });
  const encoded = btoa('existing-image');
  let putCount = 0;
  const restoreFetch = installFetch(async (_url, options = {}) => {
    if (options.method === 'PUT') {
      putCount++;
      return response({ content: { sha: 'unexpected' } });
    }
    return response({ sha: 'existing-sha', content: encoded });
  });

  try {
    assert.equal(
      await uploadAsset(
        'mock-owner/mock-data',
        TOKEN,
        'img_same',
        image
      ),
      'assets/img_same.jpg'
    );
    await assert.rejects(
      uploadAsset(
        'mock-owner/mock-data',
        TOKEN,
        'img_same',
        new Blob(['changed-image'], { type: 'image/jpeg' })
      ),
      /已存在但内容不同.*已拒绝覆盖/
    );
    assert.equal(putCount, 0);
  } finally {
    restoreFetch();
  }
});

test('new-device asset resolution uses private asset mappings, not external image URLs', async () => {
  const data = {
    games: [{ id: 'game-1', cover: 'img_cover' }],
    activities: {
      'game-1': [{
        id: 'activity-1',
        bannerUrl: 'img_banner',
        modules: [{
          items: [{ imgUrl: 'img_item' }],
          sceneImages: [{ url: 'https://old-public.example/image.jpg' }]
        }]
      }]
    },
    assetPaths: {
      img_cover: 'assets/img_cover.jpg',
      img_banner: 'assets/img_banner.jpg',
      img_item: 'assets/img_item.jpg'
    }
  };
  const requested = [];
  const assets = await downloadRemoteAssets({
    repo: 'mock-owner/mock-data',
    token: TOKEN,
    data,
    download: async (_repo, _token, path) => {
      requested.push(path);
      return new Blob([path], { type: 'image/jpeg' });
    }
  });

  assert.deepEqual(imageIdsIn(data), ['img_cover', 'img_banner', 'img_item']);
  assert.deepEqual(requested, [
    'assets/img_cover.jpg',
    'assets/img_banner.jpg',
    'assets/img_item.jpg'
  ]);
  assert.equal(assets.length, 3);
});

test('a new device downloads all 1017 images through private repository paths', async () => {
  const data = makeSyncData(1017);
  data.assetPaths = Object.fromEntries(
    imageIdsIn(data).map(id => [id, `assets/${id}.jpg`])
  );
  const requestedPaths = [];
  const imageBase64 = btoa('mock-image');
  const restoreFetch = installFetch(async url => {
    const path = new URL(url).pathname.split('/contents/')[1];
    requestedPaths.push(path);
    return response({ content: imageBase64, encoding: 'base64' });
  });

  try {
    const assets = await downloadRemoteAssets({
      repo: 'mock-owner/mock-data',
      token: TOKEN,
      data
    });
    assert.equal(assets.length, 1017);
    assert.equal(requestedPaths.length, 1017);
    assert.equal(requestedPaths[0], 'assets/img_0000.jpg');
    assert.equal(requestedPaths.at(-1), 'assets/img_1016.jpg');
    assert.ok(requestedPaths.every(path => path.startsWith('assets/')));
  } finally {
    restoreFetch();
  }
});

test('data files over 1 MB fall back to reading the raw GitHub response', async () => {
  const largeData = {
    ...makeSyncData(0),
    games: [{ id: 'game-1', name: 'Mock game' }],
    activities: { 'game-1': [] },
    padding: 'x'.repeat(1_100_000)
  };
  const rawText = JSON.stringify(largeData);
  assert.ok(new TextEncoder().encode(rawText).length > 1_000_000);
  let requestCount = 0;
  const restoreFetch = installFetch(async (_url, options = {}) => {
    requestCount++;
    if (requestCount === 1) {
      return response({ sha: 'large-file-sha', content: '', encoding: 'none' });
    }
    assert.equal(
      options.headers.Accept,
      'application/vnd.github.raw+json'
    );
    return new Response(rawText, { status: 200 });
  });

  try {
    const result = await fetchRemote('mock-owner/mock-data', TOKEN);
    assert.equal(result.sha, 'large-file-sha');
    assert.equal(result.data.padding.length, 1_100_000);
    assert.equal(requestCount, 2);
  } finally {
    restoreFetch();
  }
});

test('same-activity edits on two devices are reported as conflicts', () => {
  const base = {
    games: [{ id: 'game-1', name: 'Game' }],
    activities: {
      'game-1': [{ id: 'activity-1', title: 'Base', note: '' }]
    },
    tags: {},
    assetPaths: {}
  };
  const local = structuredClone(base);
  local.activities['game-1'][0].note = 'local edit';
  const remote = structuredClone(base);
  remote.activities['game-1'][0].title = 'remote edit';

  const result = threeWayMerge(base, local, remote);
  assert.ok(result.conflicts.includes('活动 game-1：Base'));
  assert.equal(result.merged.activities['game-1'][0].note, 'local edit');
  assert.match(conflictForRemote('base-sha', 'remote-sha'), /已拦截自动应用/);
});

test('GitHub API errors remain visible and understandable', async () => {
  const restoreFetch = installFetch(async () =>
    response({ message: 'Bad credentials' }, 401)
  );
  try {
    await assert.rejects(
      fetchRemote('mock-owner/mock-data', TOKEN),
      /GitHub 401: Bad credentials/
    );
  } finally {
    restoreFetch();
  }
});
