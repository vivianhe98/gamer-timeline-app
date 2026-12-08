import { dbSet, imageToBlob } from './db';

/**
 * 将旧版 JSON 的内嵌图片和外链图片暂存到本机。
 * 任一图片处理失败时停止，不应用活动数据，也不上传 GitHub。
 */
export async function prepareLegacyData(input, onProgress = () => {}) {
  if (
    !input ||
    !Array.isArray(input.games) ||
    !input.activities ||
    typeof input.activities !== 'object' ||
    Array.isArray(input.activities)
  ) {
    throw new Error('这不是有效的旧版游戏活动数据文件');
  }

  const data = structuredClone(input);
  const imageValues = new Set();

  function collect(value) {
    if (
      typeof value === 'string' &&
      (value.startsWith('data:image/') || /^https?:\/\//.test(value))
    ) {
      imageValues.add(value);
    }
  }

  for (const game of data.games) collect(game.cover);

  for (const list of Object.values(data.activities)) {
    if (!Array.isArray(list)) {
      throw new Error('旧版活动列表格式不正确，已停止迁移');
    }

    for (const activity of list) {
      collect(activity.bannerUrl);

      for (const module of activity.modules || []) {
        collect(module.bgImage);

        for (const item of module.items || []) {
          collect(item.imgUrl);
        }

        for (const image of [
          ...(module.charImages || []),
          ...(module.sceneImages || [])
        ]) {
          collect(image.url);
        }
      }
    }
  }

  const converted = new Map();
  const values = [...imageValues];

  for (let index = 0; index < values.length; index++) {
    const value = values[index];
    onProgress(index + 1, values.length);

    let response;
    try {
      response = await fetch(value, { cache: 'no-store' });
    } catch (error) {
      throw new Error(
        `第 ${index + 1}/${values.length} 张图片无法下载；` +
        `已停止迁移。图片地址：${value.slice(0, 180)}；` +
        `原因：${error.message}`
      );
    }

    if (!response.ok) {
      throw new Error(
        `第 ${index + 1}/${values.length} 张图片返回 HTTP ` +
        `${response.status}；已停止迁移。地址：${value.slice(0, 180)}`
      );
    }

    const original = await response.blob();

    if (!original.type.startsWith('image/')) {
      throw new Error(
        `第 ${index + 1}/${values.length} 个资源不是图片；已停止迁移`
      );
    }

    // 统一转为 JPEG Blob，与新版 assets/<图片ID>.jpg 保持一致。
    const blob = await imageToBlob(original);
    const id = `img_${crypto.randomUUID()}`;
    await dbSet('assets', id, blob);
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
      delete activity.isExpanded;

      for (const module of activity.modules || []) {
        module.bgImage = replace(module.bgImage);
        delete module.cachedImg;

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
      schemaVersion: 2,
      updatedAt: new Date().toISOString(),
      games: data.games,
      activities: data.activities,
      tags: data.gameTags || data.tags || {},
      assetPaths: {}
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
