import { dbBatch, dbKeys, dbSet, imageToBlob } from './db.js';
import { cloneData } from './data-clone.js';

/**
 * 将旧版 JSON 的内嵌图片和外链图片暂存到本机。
 * 任一图片处理失败时停止，不应用活动数据，也不上传 GitHub。
 */
export async function prepareLegacyData(
  input,
  onProgress = () => {},
  { onAssetStaged = () => {} } = {}
) {
  if (
    !input ||
    !Array.isArray(input.games) ||
    !input.activities ||
    typeof input.activities !== 'object' ||
    Array.isArray(input.activities)
  ) {
    throw new Error('这不是有效的旧版游戏活动数据文件');
  }

  const data = cloneData(input);
  const imageLabels = new Map();

  function collect(value, label) {
    if (
      typeof value === 'string' &&
      (value.startsWith('data:image/') || /^https?:\/\//.test(value))
    ) {
      if (!imageLabels.has(value)) imageLabels.set(value, []);
      imageLabels.get(value).push(label);
    }
  }

  for (const [index, game] of data.games.entries()) {
    collect(game.cover, `游戏「${game.name || game.id || index + 1}」封面`);
  }

  for (const [gameId, list] of Object.entries(data.activities)) {
    if (!Array.isArray(list)) {
      throw new Error('旧版活动列表格式不正确，已停止迁移');
    }

    for (const [activityIndex, activity] of list.entries()) {
      const activityLabel =
        `游戏 ${gameId} 的活动「${activity.title || activity.id || activityIndex + 1}」`;
      collect(activity.bannerUrl, `${activityLabel}活动图`);

      for (const [moduleIndex, module] of (activity.modules || []).entries()) {
        const moduleLabel = `${activityLabel}的子模块 ${moduleIndex + 1}`;
        collect(module.bgImage, `${moduleLabel}背景图`);

        for (const [itemIndex, item] of (module.items || []).entries()) {
          collect(
            item.imgUrl,
            `${moduleLabel}的收藏项「${item.name || item.id || itemIndex + 1}」`
          );
        }

        for (const [imageIndex, image] of (module.charImages || []).entries()) {
          collect(image.url, `${moduleLabel}人物图库 ${imageIndex + 1}`);
        }
        for (const [imageIndex, image] of (module.sceneImages || []).entries()) {
          collect(image.url, `${moduleLabel}剧情图库 ${imageIndex + 1}`);
        }
      }
    }
  }

  const converted = new Map();
  const values = [...imageLabels.keys()];

  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    onProgress(index + 1, values.length);

    let response;
    try {
      response = await fetch(value, { cache: 'no-store' });
    } catch (error) {
      throw new Error(
        `${imageLabels.get(value)[0]}（${index + 1}/${values.length}）无法下载；` +
        `已停止迁移。图片地址：${value.slice(0, 180)}；` +
        `原因：${error.message}`
      );
    }

    if (!response.ok) {
      throw new Error(
        `${imageLabels.get(value)[0]}（${index + 1}/${values.length}）返回 HTTP ` +
        `${response.status}；已停止迁移。地址：${value.slice(0, 180)}`
      );
    }

    let original;
    try {
      original = await response.blob();
    } catch (error) {
      throw new Error(
        `${imageLabels.get(value)[0]}（${index + 1}/${values.length}）读取失败：` +
        `${error.message}；已停止迁移`
      );
    }

    if (!original.type.startsWith('image/')) {
      throw new Error(
        `${imageLabels.get(value)[0]}（${index + 1}/${values.length}）不是图片；` +
        '已停止迁移'
      );
    }

    // 统一转为 JPEG Blob，与新版 assets/<图片ID>.jpg 保持一致。
    let blob;
    try {
      blob = await imageToBlob(original);
    } catch (error) {
      throw new Error(
        `${imageLabels.get(value)[0]}（${index + 1}/${values.length}）保存失败：` +
        `${error.message}；已停止迁移`
      );
    }
    const id = `img_${crypto.randomUUID()}`;
    try {
      await dbSet('assets', id, blob);
    } catch (error) {
      throw new Error(
        `${imageLabels.get(value)[0]}（${index + 1}/${values.length}）写入本机失败：` +
        `${error.message}；已停止迁移`
      );
    }
    onAssetStaged(id);
    converted.set(value, id);
  }

  function replace(value) {
    return converted.get(value) || value || '';
  }

  for (const game of data.games) {
    game.cover = replace(game.cover);
  }

  for (const list of Object.values(data.activities)) {
    for (const activity of list) {
      activity.bannerUrl = replace(activity.bannerUrl);

      for (const module of activity.modules || []) {
        module.bgImage = replace(module.bgImage);

        for (const item of module.items || []) {
          item.imgUrl = replace(item.imgUrl);
        }

        for (const image of [
          ...(module.charImages || []),
          ...(module.sceneImages || [])
        ]) {
          image.url = replace(image.url);
        }
      }
    }
  }

  return {
    data: {
      ...data,
      schemaVersion: 2,
      updatedAt: new Date().toISOString(),
      games: data.games,
      activities: data.activities,
      tags: data.gameTags || data.tags || {},
      assetPaths: data.assetPaths || {}
    },
    report: {
      gameCount: data.games.length,
      activityCount: Object.values(data.activities)
        .reduce((count, list) => count + list.length, 0),
      imageReferences: values.length,
      note: '图片已暂存到本机；活动数据尚未应用或上传。'
    }
  };
}

export async function importLegacyData({
  input,
  currentRoot,
  createSnapshot,
  onProgress = () => {},
  prepare = prepareLegacyData,
  listActivityIds = dbKeys,
  writeBatch = dbBatch
}) {
  await createSnapshot();
  const stagedAssetIds = [];
  let committed = false;

  try {
    const prepared = await prepare(input, onProgress, {
      onAssetStaged: id => stagedAssetIds.push(id)
    });
    const importedRoot = {
      ...cloneData(currentRoot),
      ...prepared.data,
      schemaVersion: 2,
      tags: cloneData(prepared.data.tags || {}),
      gameTags: cloneData(prepared.data.gameTags || prepared.data.tags || {}),
      assetPaths: {},
      syncBase: null,
      syncSha: null
    };
    const importedActivities = prepared.data.activities;
    const entries = [
      ['meta', 'root', importedRoot],
      ...Object.entries(importedActivities)
        .map(([id, list]) => ['activities', id, list])
    ];
    const retainedIds = new Set([
      ...Object.keys(importedActivities),
      ...importedRoot.games.map(game => game.id)
    ]);
    for (const id of await listActivityIds('activities')) {
      if (!retainedIds.has(id)) entries.push(['activities', id, undefined, 'delete']);
    }
    for (const game of importedRoot.games) {
      if (!Object.hasOwn(importedActivities, game.id)) {
        entries.push(['activities', game.id, []]);
      }
    }
    await writeBatch(entries);
    committed = true;
    return { importedRoot, importedActivities, report: prepared.report };
  } catch (cause) {
    if (!committed && stagedAssetIds.length) {
      try {
        await writeBatch(
          stagedAssetIds.map(id => ['assets', id, undefined, 'delete'])
        );
      } catch (cleanupError) {
        throw new AggregateError(
          [cause, cleanupError],
          `迁移失败，且清理暂存图片失败：${cleanupError.message}`
        );
      }
    }
    throw cause;
  }
}
/**
 * 只检查旧版数据结构和数量，不转换图片、不写入 IndexedDB。
 */
export function inspectLegacyData(input) {
  if (
    !input ||
    !Array.isArray(input.games) ||
    !input.activities ||
    typeof input.activities !== 'object' ||
    Array.isArray(input.activities)
  ) {
    throw new Error('文件缺少旧版 games 或 activities 数据');
  }

  let activityCount = 0;
  let embeddedImages = 0;
  let externalImages = 0;

  function countImage(value) {
    if (typeof value !== 'string') return;
    if (value.startsWith('data:image/')) embeddedImages++;
    else if (/^https?:\/\//.test(value)) externalImages++;
  }

  for (const game of input.games) countImage(game.cover);

  for (const list of Object.values(input.activities)) {
    if (!Array.isArray(list)) {
      throw new Error('某个游戏的活动列表格式不正确');
    }

    activityCount += list.length;

    for (const activity of list) {
      countImage(activity.bannerUrl);

      for (const module of activity.modules || []) {
        countImage(module.bgImage);

        for (const item of module.items || []) {
          countImage(item.imgUrl);
        }

        for (const image of [
          ...(module.charImages || []),
          ...(module.sceneImages || [])
        ]) {
          countImage(image.url);
        }
      }
    }
  }

  return {
    gameCount: input.games.length,
    activityCount,
    embeddedImages,
    externalImages
  };
}
