import { storeImage } from './db';

/**
 * 把旧版导出的 JSON 转成新版数据结构。
 * 仅转换内嵌的 Base64 图片；旧仓库图片 URL 暂时保留，
 * 后续迁移时须逐一核对，不能直接认为图片已搬入私有仓库。
 */
export async function prepareLegacyData(input) {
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
  const oldImageUrls = new Set();
  let convertedImages = 0;

  async function convertImage(value) {
    if (typeof value !== 'string' || !value) return value || '';

    if (value.startsWith('data:image/')) {
      const response = await fetch(value);
      const blob = await response.blob();
      const id = await storeImage(blob);
      convertedImages++;
      return id;
    }

    if (value.startsWith('http://') || value.startsWith('https://')) {
      oldImageUrls.add(value);
    }

    return value;
  }

  for (const game of data.games) {
    game.cover = await convertImage(game.cover);
  }

  for (const list of Object.values(data.activities)) {
    if (!Array.isArray(list)) {
      throw new Error('旧版活动列表格式不正确，已停止转换');
    }

    for (const activity of list) {
      activity.bannerUrl = await convertImage(activity.bannerUrl);
      delete activity.isExpanded;

      for (const module of activity.modules || []) {
        module.bgImage = await convertImage(module.bgImage);
        delete module.cachedImg;

        for (const item of module.items || []) {
          item.imgUrl = await convertImage(item.imgUrl);
        }

        for (const image of [
          ...(module.charImages || []),
          ...(module.sceneImages || [])
        ]) {
          image.url = await convertImage(image.url);
        }
      }
    }
  }

  const converted = {
    schemaVersion: 2,
    updatedAt: new Date().toISOString(),
    games: data.games,
    activities: data.activities,
    tags: data.gameTags || data.tags || {},
    assetPaths: {}
  };

  return {
    data: converted,
    report: {
      convertedImages,
      oldImageUrls: [...oldImageUrls],
      activityCount: Object.values(converted.activities)
        .reduce((count, list) => count + list.length, 0)
    }
  };
}
