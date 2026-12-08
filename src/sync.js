const DATA_PATH = 'game_timeline_data.json';
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_AUTOMATIC_RETRY_WAIT_MS = 30_000;
const IMAGE_FIELDS = new Set([
  'cover', 'bannerUrl', 'bgImage', 'imgUrl', 'url', 'originalUrl'
]);

function api(repo, path) {
  return `https://api.github.com/repos/${repo}/contents/${path}`;
}

function headers(token) {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28'
  };
}

function encodeUTF8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function decodeUTF8(base64) {
  const binary = atob(base64.replace(/\s/g, ''));
  return new TextDecoder().decode(
    Uint8Array.from(binary, char => char.charCodeAt(0))
  );
}

async function githubRequest(url, options = {}) {
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetch(url, { cache: 'no-store', ...options });
    } catch (cause) {
      throw new Error(`无法连接 GitHub API：${cause.message}`);
    }

    if (response.status === 404) return null;
    if (response.ok) return response;

    let details = '';
    try {
      details = (await response.json()).message || '';
    } catch {
      details = response.statusText || '';
    }

    const limited =
      response.status === 429 ||
      (response.status === 403 &&
        (/rate.?limit/i.test(details) ||
          response.headers.get('X-RateLimit-Remaining') === '0'));
    if (!limited) {
      throw new Error(`GitHub ${response.status}: ${details || '请求失败'}`);
    }

    const retryAfter = response.headers.get('Retry-After');
    const resetAt = Number(response.headers.get('X-RateLimit-Reset'));
    const retryAfterMs = retryAfter
      ? Math.max(
          0,
          Number.isFinite(Number(retryAfter))
            ? Number(retryAfter) * 1000
            : Date.parse(retryAfter) - Date.now()
        )
      : Number.isFinite(resetAt) && resetAt > 0
        ? Math.max(0, resetAt * 1000 - Date.now())
        : Math.min(1000 * (2 ** attempt), 8000);

    if (attempt >= MAX_RATE_LIMIT_RETRIES) {
      throw new Error(
        `GitHub ${response.status}：触发 API 限流，已重试 ${attempt} 次；` +
        `请稍后再试。${details}`
      );
    }
    if (retryAfterMs > MAX_AUTOMATIC_RETRY_WAIT_MS) {
      throw new Error(
        `GitHub ${response.status}：触发 API 限流，建议 ${Math.ceil(retryAfterMs / 1000)} 秒后重试；` +
        `为避免页面长时间等待，本次未自动重试。${details}`
      );
    }
    await new Promise(resolve => setTimeout(resolve, retryAfterMs));
  }
}

export function validateData(data) {
  if (
    !data ||
    data.schemaVersion !== 2 ||
    !Array.isArray(data.games) ||
    !data.activities ||
    typeof data.activities !== 'object' ||
    Array.isArray(data.activities) ||
    !data.tags ||
    typeof data.tags !== 'object' ||
    !data.assetPaths ||
    typeof data.assetPaths !== 'object'
  ) {
    throw new Error('数据格式错误或版本不兼容：需要 schemaVersion 2');
  }

  for (const list of Object.values(data.activities)) {
    if (!Array.isArray(list)) {
      throw new Error('活动数据格式错误');
    }
  }
}

export function imageIdsIn(value) {
  const ids = new Set();
  const visited = new WeakSet();
  function visit(item, field = '') {
    if (typeof item === 'string') {
      if (IMAGE_FIELDS.has(field) && item.startsWith('img_')) ids.add(item);
      return;
    }
    if (!item || typeof item !== 'object' || visited.has(item)) return;
    visited.add(item);
    for (const [field, child] of Object.entries(item)) visit(child, field);
  }
  visit(value);
  return [...ids];
}

export async function downloadRemoteAssets({
  repo,
  token,
  data,
  onProgress = () => {},
  download = downloadAsset
}) {
  const ids = imageIdsIn(data);
  const assets = [];
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index];
    const path = data.assetPaths?.[id];
    if (!path) {
      throw new Error(
        `第 ${index + 1}/${ids.length} 个远端图片 ${id} 没有 assetPaths 映射。`
      );
    }
    try {
      assets.push([id, await download(repo, token, path)]);
    } catch (cause) {
      throw new Error(
        `图片 ${index + 1}/${ids.length}（${id}，${path}）下载失败：${cause.message}`
      );
    }
    onProgress(index + 1, ids.length, id);
  }
  return assets;
}

export async function fetchRemote(repo, token, ref = '') {
  const suffix = ref ? `?ref=${encodeURIComponent(ref)}` : '';
  const response = await githubRequest(
    api(repo, DATA_PATH) + suffix,
    { headers: headers(token) }
  );

  if (!response) return { sha: null, data: null };

  const body = await response.json();
  let text = '';

  if (typeof body.content === 'string' && body.content.trim()) {
    text = decodeUTF8(body.content);
  } else {
    const rawResponse = await githubRequest(
      api(repo, DATA_PATH) + suffix,
      {
        headers: {
          ...headers(token),
          Accept: 'application/vnd.github.raw+json'
        }
      }
    );
    if (!rawResponse) throw new Error('云端数据文件在读取时已消失');
    const rawText = await rawResponse.text();

    try {
      const wrapper = JSON.parse(rawText);
      if (typeof wrapper.content === 'string' && wrapper.content.trim()) {
        text = decodeUTF8(wrapper.content);
      } else if (wrapper.games || wrapper.activities) {
        text = rawText;
      } else {
        throw new Error('GitHub 未返回文件内容');
      }
    } catch (error) {
      if (error instanceof SyntaxError) {
        text = rawText;
      } else {
        throw error;
      }
    }
  }

  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`云端数据不是有效 JSON：${error.message}`);
  }
  validateData(data);

  return { sha: body.sha, data };
}

export function describeDiff(local, remote) {
  const localGames = local?.games?.length || 0;
  const remoteGames = remote?.games?.length || 0;
  const localActs = Object.values(local?.activities || {})
    .reduce((n, list) => n + list.length, 0);
  const remoteActs = Object.values(remote?.activities || {})
    .reduce((n, list) => n + list.length, 0);

  return [
    `游戏：本地 ${localGames} / 来源 ${remoteGames}`,
    `活动：本地 ${localActs} / 来源 ${remoteActs}`,
    `来源更新时间：${remote?.updatedAt || '未知'}`
  ].join('\n');
}

export function conflictForRemote(localSha, remoteSha, source = 'head') {
  if (source === 'history') return '';
  const local = localSha || null;
  const remote = remoteSha || null;
  if (local === remote) return '';
  if (!local && remote) {
    return '本机没有共同同步基线，云端已有版本；预览不会覆盖本机。若确认采用云端，请显式确认覆盖。';
  }
  if (local && !remote) {
    return '本机记录了云端 SHA，但远端文件已不存在；为避免意外重建或覆盖，已拦截应用。';
  }
  return '云端文件 SHA 已变化，与本机同步基线不一致；已拦截自动应用。可核对历史版本后再明确覆盖。';
}

function entityMap(list = []) {
  return new Map(list.map(item => [item.id, item]));
}

function same(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/*
 * 只自动合并彼此独立的记录。
 * 同一活动在两台设备都被改动时，记录冲突，不擅自覆盖。
 */
function mergeEntities(base, local, remote, conflicts, label) {
  const b = entityMap(base);
  const l = entityMap(local);
  const r = entityMap(remote);
  const result = [];

  for (const id of new Set([...b.keys(), ...l.keys(), ...r.keys()])) {
    const bv = b.get(id);
    const lv = l.get(id);
    const rv = r.get(id);

    const localChanged = !same(lv, bv);
    const remoteChanged = !same(rv, bv);

    let chosen;
    if (localChanged && remoteChanged && !same(lv, rv)) {
      conflicts.push(
        `${label}：${lv?.title || rv?.title || lv?.name || rv?.name || id}`
      );
      chosen = lv;
    } else {
      chosen = remoteChanged ? rv : lv;
    }

    if (chosen) result.push(chosen);
  }

  return result;
}

export function threeWayMerge(base, local, remote) {
  if (!base) {
    return {
      merged: null,
      conflicts: ['没有共同同步基线，无法安全自动合并']
    };
  }

  const conflicts = [];
  const allGameIds = new Set([
    ...Object.keys(base.activities || {}),
    ...Object.keys(local.activities || {}),
    ...Object.keys(remote.activities || {})
  ]);

  const activities = {};
  for (const gid of allGameIds) {
    activities[gid] = mergeEntities(
      base.activities?.[gid],
      local.activities?.[gid],
      remote.activities?.[gid],
      conflicts,
      `活动 ${gid}`
    );
  }

  const tags = {};
  for (const gid of new Set([
    ...Object.keys(base.tags || {}),
    ...Object.keys(local.tags || {}),
    ...Object.keys(remote.tags || {})
  ])) {
    const b = base.tags?.[gid] || [];
    const l = local.tags?.[gid] || [];
    const r = remote.tags?.[gid] || [];

    if (!same(l, b) && !same(r, b) && !same(l, r)) {
      conflicts.push(`标签 ${gid}`);
    }

    tags[gid] = same(l, b) ? r : l;
  }

  return {
    conflicts,
    merged: {
      schemaVersion: 2,
      updatedAt: new Date().toISOString(),
      games: mergeEntities(
        base.games, local.games, remote.games, conflicts, '游戏'
      ),
      activities,
      tags,
      assetPaths: {
        ...remote.assetPaths,
        ...local.assetPaths
      }
    }
  };
}

async function blobToBase64(blob) {
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBlob(content, type = 'image/jpeg') {
  const binary = atob(content.replace(/\s/g, ''));
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return new Blob([bytes], { type });
}

async function blobsEqual(first, second) {
  if (first.size !== second.size) return false;
  const [left, right] = await Promise.all([
    first.arrayBuffer(),
    second.arrayBuffer()
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  for (let index = 0; index < a.length; index++) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

export async function uploadAsset(repo, token, id, blob) {
  const path = `assets/${id}.jpg`;
  const existing = await githubRequest(api(repo, path), {
    headers: headers(token)
  });
  let sha;
  if (existing) {
    const body = await existing.json();
    const remoteBlob = typeof body.content === 'string' && body.content.trim()
      ? base64ToBlob(body.content)
      : await downloadAsset(repo, token, path);
    if (!(await blobsEqual(blob, remoteBlob))) {
      throw new Error(
        `远端图片 ${path} 已存在但内容不同；为保护现有同步版本，已拒绝覆盖。`
      );
    }
    return path;
  }

  const response = await githubRequest(api(repo, path), {
    method: 'PUT',
    headers: {
      ...headers(token),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      message: `Add asset ${id}`,
      content: await blobToBase64(blob),
      ...(sha ? { sha } : {})
    })
  });

  if (!response) throw new Error(`图片 ${id} 上传失败`);
  return path;
}

export async function downloadAsset(repo, token, path) {
  const response = await githubRequest(api(repo, path), {
    headers: headers(token)
  });
  if (!response) throw new Error(`云端图片不存在：${path}`);

  const body = await response.json();
  if (typeof body.content === 'string' && body.content.trim()) {
    return base64ToBlob(body.content);
  }

  const rawResponse = await githubRequest(
    api(repo, path),
    {
      headers: {
        ...headers(token),
        Accept: 'application/vnd.github.raw+json'
      }
    }
  );
  if (!rawResponse) throw new Error(`云端图片在读取时已消失：${path}`);
  const blob = await rawResponse.blob();
  if (!blob.size) throw new Error(`云端图片内容为空：${path}`);
  return blob;
}

export async function putRemote(repo, token, data, expectedSha) {
  validateData(data);

  const response = await githubRequest(api(repo, DATA_PATH), {
    method: 'PUT',
    headers: {
      ...headers(token),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      message: `Sync timeline ${new Date().toISOString()}`,
      content: encodeUTF8(JSON.stringify(data)),
      ...(expectedSha ? { sha: expectedSha } : {})
    })
  });

  if (!response) throw new Error('云端提交失败');
  return (await response.json()).content.sha;
}

export async function pushWithAssets({
  repo,
  token,
  data,
  assetIds,
  loadAsset,
  expectedSha,
  onProgress = () => {},
  upload = uploadAsset,
  commit = putRemote
}) {
  const payload = structuredClone(data);
  for (let index = 0; index < assetIds.length; index++) {
    const id = assetIds[index];
    try {
      const blob = await loadAsset(id);
      if (!(blob instanceof Blob)) {
        throw new Error(`本机图片 ${id} 缺失`);
      }
      payload.assetPaths[id] = await upload(repo, token, id, blob);
      onProgress(index + 1, assetIds.length, id);
    } catch (cause) {
      throw new Error(
        `图片 ${index + 1}/${assetIds.length}（${id}）上传失败；` +
        `已完成 ${index}/${assetIds.length} 张，数据文件尚未提交。${cause.message}`
      );
    }
  }

  validateData(payload);
  const sha = await commit(repo, token, payload, expectedSha);
  return { payload, sha };
}

export async function fetchHistory(repo, token) {
  const url =
    `https://api.github.com/repos/${repo}/commits?path=${DATA_PATH}&per_page=20`;
  const response = await githubRequest(url, {
    headers: headers(token)
  });
  return response ? await response.json() : [];
}
