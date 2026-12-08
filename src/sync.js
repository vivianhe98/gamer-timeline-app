const DATA_PATH = 'game_timeline_data.json';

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
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeUTF8(base64) {
  const binary = atob(base64.replace(/\s/g, ''));
  return new TextDecoder().decode(
    Uint8Array.from(binary, char => char.charCodeAt(0))
  );
}

async function githubRequest(url, options = {}) {
  const response = await fetch(url, { cache: 'no-store', ...options });

  if (response.status === 404) return null;

  if (!response.ok) {
    let details = '';
    try {
      details = (await response.json()).message || '';
    } catch {
      details = response.statusText;
    }
    throw new Error(`GitHub ${response.status}: ${details}`);
  }

  return response;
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

export async function fetchRemote(repo, token, ref = '') {
  const suffix = ref ? `?ref=${encodeURIComponent(ref)}` : '';
  const response = await githubRequest(
    api(repo, DATA_PATH) + suffix,
    { headers: headers(token) }
  );

  if (!response) return { sha: null, data: null };

  const body = await response.json();
  const data = JSON.parse(decodeUTF8(body.content));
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

export async function uploadAsset(repo, token, id, blob) {
  const path = `assets/${id}.jpg`;
  const response = await githubRequest(api(repo, path), {
    method: 'PUT',
    headers: {
      ...headers(token),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      message: `Add asset ${id}`,
      content: await blobToBase64(blob)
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
  const binary = atob(body.content.replace(/\s/g, ''));
  const bytes = Uint8Array.from(binary, char => char.charCodeAt(0));
  return new Blob([bytes], { type: 'image/jpeg' });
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

export async function fetchHistory(repo, token) {
  const url =
    `https://api.github.com/repos/${repo}/commits?path=${DATA_PATH}&per_page=20`;
  const response = await githubRequest(url, {
    headers: headers(token)
  });
  return response ? await response.json() : [];
}
