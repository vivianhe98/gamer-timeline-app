<script setup>
import {
  computed,
  onBeforeUnmount,
  onMounted,
  reactive,
  ref,
  watch
} from 'vue';
import {
  dbBatch,
  dbGet,
  dbKeys,
  listSnapshots,
  saveSnapshot,
  storeImage
} from './db';
import { importLegacyData, inspectLegacyData } from './legacy';
import { cloneData } from './data-clone';
import {
  downloadRemoteAssets,
  conflictForRemote as describeRemoteConflict,
  fetchHistory,
  fetchRemote,
  imageIdsIn,
  pushWithAssets,
  validateData
} from './sync';
import { centerCropRect, gridCropRects } from './image-tools';

const defaultGames = [
  {
    id: 'inikki',
    name: '无限暖暖',
    type: 'suit',
    cover: 'https://images.unsplash.com/photo-1534447677768-be436bb09401?w=600&auto=format&fit=crop&q=80'
  },
  {
    id: 'snikki',
    name: '闪耀暖暖',
    type: 'suit',
    cover: 'https://images.unsplash.com/photo-1579783900882-c0d3dad7b119?w=600&auto=format&fit=crop&q=80'
  },
  {
    id: 'wd',
    name: '未定事件簿',
    type: 'card',
    cover: 'https://images.unsplash.com/photo-1519681393784-d120267933ba?w=600&auto=format&fit=crop&q=80'
  },
  {
    id: 'sjzw',
    name: '世界之外',
    type: 'card',
    cover: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=600&auto=format&fit=crop&q=80'
  },
  {
    id: 'ymzx',
    name: '夜幕之下',
    type: 'card',
    cover: 'https://images.unsplash.com/photo-1509198397868-475647b2a1e5?w=600&auto=format&fit=crop&q=80'
  }
];

const defaultTags = {
  inikki: ['5星限定', '5星奇迹', '复刻阁'],
  snikki: ['闪耀套', '非凡套', '累充'],
  wd: ['限定卡池', '生日活动', '左然', '夏彦', '莫弈', '陆景和'],
  sjzw: ['世界卡', '无量阁', '顾时夜', '柏源', '易遇', '夏萧因'],
  ymzx: ['限定卡面', '主线卡', '充值']
};

const root = reactive({
  schemaVersion: 2,
  games: cloneData(defaultGames),
  tags: cloneData(defaultTags),
  gameTags: cloneData(defaultTags),
  updatedAt: '',
  assetPaths: {},
  syncBase: null,
  syncSha: null
});
const activities = reactive({});
const assetUrls = reactive({});
const ready = ref(false);
const error = ref('');
const notice = ref('');
const activeGameId = ref('');
const layout = ref('vertical');
const viewMode = ref('timeline');
const search = ref('');
const activityFilter = ref('all');
const sourceFilter = ref('all');
const collectionFilter = ref('all');
const characterFilter = ref('all');
const expandedIds = reactive(new Set());
const editingActivity = ref(false);
const activityForm = ref({});
const editingGame = ref(false);
const gameForm = ref({});
const imagePreview = ref(null);
const tagsDialog = ref(false);
const statsDialog = ref(false);
const newTag = ref('');
const calendarMonth = ref(new Date().toISOString().slice(0, 7));
const ocrStatus = ref('');
const ocrFile = ref(null);
const gridDrafts = reactive({});
const cropDialog = ref(false);
const cropTarget = ref(null);
const cropRatio = ref('1:1');
const cropPreviewUrl = ref('');
const cropPreviewBlob = ref(null);
const cropStatus = ref('');
const cropBusy = ref(false);
const posterBusyId = ref('');
const imageFields = new Set([
  'cover', 'bannerUrl', 'bgImage', 'imgUrl', 'url', 'originalUrl'
]);

const legacyPreview = ref(null);
const legacyStatus = ref('');
const legacyProgress = ref('');
const legacyBusy = ref(false);

const syncDialog = ref(false);
const syncRepo = ref('');
const syncToken = ref('');
const syncStatus = ref('');
const syncBusy = ref(false);
const syncPreview = ref(null);
const syncHistory = ref([]);
const syncConflictOverride = ref(false);
const localSnapshots = ref([]);
const restoreDialog = ref(false);

const activeGame = computed(() =>
  root.games.find(game => game.id === activeGameId.value) || null
);

function dateNumber(value) {
  if (!value) return 0;
  const parsed = Date.parse(`${value}T12:00:00`);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function todayString() {
  const now = new Date();
  return [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ].join('-');
}

function sortedActivities(list = []) {
  return [...list].sort((a, b) =>
    dateNumber(b.startDate || b.endDate) - dateNumber(a.startDate || a.endDate) ||
    String(b.id || '').localeCompare(String(a.id || ''))
  );
}

const currentActivities = computed(() =>
  sortedActivities(activities[activeGameId.value] || [])
);

const currentBackground = computed(() => {
  const latest = currentActivities.value.find(activity => activity.bannerUrl);
  return imageUrl(latest?.bannerUrl || activeGame.value?.cover);
});

function statusOf(activity) {
  if (activity.skipped) return { key: 'skipped', text: '已跳过' };
  if (activity.permanent) return { key: 'permanent', text: '常驻' };
  if (!activity.startDate || !activity.endDate) {
    return { key: 'unknown', text: '待补时间' };
  }

  const today = todayString();
  if (today < activity.startDate) {
    const days = Math.ceil(
      (dateNumber(activity.startDate) - dateNumber(today)) / 86400000
    );
    return {
      key: 'upcoming',
      text: days <= 3 ? `即将开启 · ${days} 天` : `未开始 · ${days} 天`
    };
  }
  if (today > activity.endDate) return { key: 'ended', text: '已结束' };

  const remaining = Math.ceil(
    (dateNumber(activity.endDate) - dateNumber(today)) / 86400000
  );
  return remaining <= 3
    ? { key: 'ending', text: remaining === 0 ? '今日结束' : `即将结束 · ${remaining} 天` }
    : { key: 'active', text: `进行中 · 剩 ${remaining} 天` };
}

function activityStats(activity) {
  const result = {
    owned: 0,
    total: 0,
    pulls: 0,
    budget: 0,
    actualSpend: 0,
    recharge: 0,
    pity: 0,
    offBanner: 0,
    duplicates: 0,
    wishlist: 0,
    recentAcquisitions: 0,
    rarities: {}
  };
  for (const module of activity.modules || []) {
    if (module.moduleCategory !== 'collection') continue;
    result.pulls += Number(module.pulls) || 0;
    result.pity = Math.max(result.pity, Number(module.pityProgress) || 0);
    for (const item of module.items || []) {
      result.total++;
      if (item.owned) result.owned++;
      if (item.offBanner) result.offBanner++;
      result.duplicates += Number(item.duplicates) || 0;
      if (item.wishlist) result.wishlist++;
      if (item.rarity) {
        result.rarities[item.rarity] = (result.rarities[item.rarity] || 0) + 1;
      }
      if (item.acquiredAt?.startsWith(todayString().slice(0, 7))) {
        result.recentAcquisitions++;
      }
    }
  }
  result.budget = Number(activity.budget) || 0;
  result.actualSpend = Number(activity.actualSpend) || 0;
  result.recharge = Number(activity.recharge) || 0;
  return result;
}

const allGameActivities = computed(() =>
  root.games.flatMap(game => activities[game.id] || [])
);

const filteredActivities = computed(() =>
  currentActivities.value.filter(activity => {
    const modules = activity.modules || [];
    const text = [
      activity.title,
      activity.note,
      activity.currency,
      ...(activity.tags || []),
      ...modules.flatMap(module => [
        module.suitName,
        module.title,
        module.innerNote,
        module.storyNote,
        ...(module.tags || []),
        ...(module.items || []).flatMap(item => [
          item.name,
          item.character,
          item.rarity
        ])
      ])
    ].join(' ').toLowerCase();
    if (!text.includes(search.value.trim().toLowerCase())) return false;

    if (activityFilter.value === 'rerun' && !(Number(activity.rerunCount) > 0)) {
      return false;
    }
    if (
      activityFilter.value !== 'all' &&
      activityFilter.value !== 'rerun' &&
      statusOf(activity).key !== activityFilter.value
    ) return false;

    if (sourceFilter.value !== 'all' &&
        !modules.some(module => module.source === sourceFilter.value)) return false;

    const stats = activityStats(activity);
    if (collectionFilter.value === 'completed' &&
        (!stats.total || stats.owned !== stats.total)) return false;
    if (collectionFilter.value === 'inProgress' &&
        (!stats.total || stats.owned === stats.total)) return false;
    if (characterFilter.value !== 'all' &&
        !modules.some(module =>
          (module.items || []).some(item => item.character === characterFilter.value)
        )) return false;
    return true;
  })
);

const characters = computed(() => [...new Set(
  currentActivities.value.flatMap(activity =>
    (activity.modules || []).flatMap(module =>
      (module.items || []).map(item => item.character).filter(Boolean)
    )
  )
)].sort((a, b) => a.localeCompare(b, 'zh-CN')));

const overlappingActivities = computed(() => {
  const dated = currentActivities.value
    .filter(activity =>
      !activity.permanent &&
      !activity.skipped &&
      activity.startDate &&
      activity.endDate
    )
    .sort((a, b) => a.startDate.localeCompare(b.startDate));
  const overlaps = [];
  for (let i = 0; i < dated.length; i++) {
    for (let j = i + 1; j < dated.length; j++) {
      if (dated[j].startDate > dated[i].endDate) break;
      overlaps.push([dated[i], dated[j]]);
    }
  }
  return overlaps;
});

const stats = computed(() => {
  const totals = {
    activities: currentActivities.value.length,
    ongoing: 0,
    pulls: 0,
    owned: 0,
    items: 0,
    budget: 0,
    actualSpend: 0,
    recharge: 0,
    pity: 0,
    offBanner: 0,
    duplicates: 0,
    wishlist: 0,
    recentAcquisitions: 0,
    rarities: {}
  };
  for (const activity of currentActivities.value) {
    const status = statusOf(activity).key;
    if (status === 'active' || status === 'ending') totals.ongoing++;
    const itemStats = activityStats(activity);
    for (const key of [
      'pulls', 'owned', 'total', 'budget', 'actualSpend', 'recharge',
      'offBanner', 'duplicates', 'wishlist', 'recentAcquisitions'
    ]) {
      const target = key === 'total' ? 'items' : key;
      totals[target] += itemStats[key];
    }
    totals.pity = Math.max(totals.pity, itemStats.pity);
    for (const [rarity, count] of Object.entries(itemStats.rarities)) {
      totals.rarities[rarity] = (totals.rarities[rarity] || 0) + count;
    }
  }
  return totals;
});

const monthCells = computed(() => {
  const [year, month] = calendarMonth.value.split('-').map(Number);
  const firstDay = new Date(year, month - 1, 1);
  const totalDays = new Date(year, month, 0).getDate();
  const cells = Array(firstDay.getDay()).fill(null);
  for (let day = 1; day <= totalDays; day++) {
    const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    cells.push({
      date,
      day,
      events: currentActivities.value.filter(activity =>
        (!activity.startDate || activity.startDate <= date) &&
        (!activity.endDate || activity.endDate >= date) &&
        (activity.startDate || activity.permanent)
      )
    });
  }
  while (cells.length % 7) cells.push(null);
  return cells;
});

function imageUrl(value) {
  if (!value || typeof value !== 'string') return '';
  if (value.startsWith('img_')) return assetUrls[value] || '';
  if (value.startsWith('raw.githubusercontent.com/')) return `https://${value}`;
  if (value.startsWith('https://raw.githubusercontent.com/')) {
    const match = value.match(
      /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/
    );
    if (match) {
      const [, owner, repo, branch, path] = match;
      return `https://cdn.jsdelivr.net/gh/${owner}/${repo}@${branch}/${path}`;
    }
  }
  return value;
}

async function imageBlobFromValue(value) {
  if (!value) throw new Error('没有可用于处理的图片');
  if (value.startsWith('img_')) {
    const blob = await dbGet('assets', value);
    if (!(blob instanceof Blob)) throw new Error(`本机图片资源不存在：${value}`);
    return blob;
  }

  let response;
  try {
    response = await fetch(imageUrl(value), { mode: 'cors', cache: 'no-store' });
  } catch (cause) {
    throw new Error(`图片读取失败（网络或跨域限制）：${cause.message}`);
  }
  if (!response.ok) throw new Error(`图片请求返回 HTTP ${response.status}`);
  const blob = await response.blob();
  if (!blob.type.startsWith('image/')) {
    throw new Error('读取到的资源不是图片');
  }
  return blob;
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob(
        blob => blob ? resolve(blob) : reject(new Error('浏览器无法导出 Canvas 图片')),
        type,
        quality
      );
    } catch (cause) {
      reject(new Error(`Canvas 导出失败：${cause.message}`));
    }
  });
}

function imageFailed(event, original) {
  const image = event.target;
  if (image.dataset.retried) return;
  image.dataset.retried = 'true';
  image.src = original;
}

async function loadAssetUrl(id) {
  if (!id?.startsWith('img_') || assetUrls[id]) return;
  const blob = await dbGet('assets', id);
  if (blob instanceof Blob) assetUrls[id] = URL.createObjectURL(blob);
}

async function hydrateImageUrls(data) {
  const ids = new Set();
  const seen = new WeakSet();
  function visit(value, field = '') {
    if (typeof value === 'string') {
      if (imageFields.has(field) && value.startsWith('img_')) ids.add(value);
      return;
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    for (const [field, child] of Object.entries(value)) visit(child, field);
  }
  visit(data);
  await Promise.all([...ids].map(loadAssetUrl));
}

let saveTimer;
let persistChain = Promise.resolve();
function scheduleSave() {
  if (!ready.value) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    persistNow().catch(cause => {
      error.value = `自动保存失败：${cause.message}`;
    });
  }, 350);
}

async function persistNow() {
  clearTimeout(saveTimer);
  const entries = [['meta', 'root', cloneData(root)]];
  for (const [id, list] of Object.entries(activities)) {
    entries.push(['activities', id, cloneData(list)]);
  }
  persistChain = persistChain.catch(() => {}).then(() => dbBatch(entries));
  return persistChain;
}

watch(
  () => [root.games, root.tags, root.gameTags],
  scheduleSave,
  { deep: true }
);
watch(activities, scheduleSave, { deep: true });

function localDataSnapshot() {
  return {
    root: cloneData(root),
    activities: cloneData(activities)
  };
}

async function createLocalSnapshot(reason) {
  return saveSnapshot(localDataSnapshot(), reason);
}

function openGame(game) {
  activeGameId.value = game.id;
  search.value = '';
  activityFilter.value = 'all';
  sourceFilter.value = 'all';
  collectionFilter.value = 'all';
  characterFilter.value = 'all';
}

function openGameEditor(game = null) {
  gameForm.value = game
    ? cloneData(game)
    : { id: '', name: '', type: 'suit', cover: '' };
  editingGame.value = true;
}

function saveGame() {
  if (!gameForm.value.name?.trim()) {
    error.value = '请填写游戏名称。';
    return;
  }
  if (gameForm.value.id) {
    const index = root.games.findIndex(game => game.id === gameForm.value.id);
    if (index >= 0) Object.assign(root.games[index], cloneData(gameForm.value));
  } else {
    const game = {
      ...cloneData(gameForm.value),
      id: `game_${crypto.randomUUID()}`
    };
    root.games.push(game);
    root.tags[game.id] = ['限定', '复刻', '常驻'];
    root.gameTags[game.id] = [...root.tags[game.id]];
    activities[game.id] = [];
  }
  editingGame.value = false;
  persistNow().catch(cause => { error.value = `保存游戏失败：${cause.message}`; });
}

async function uploadImage(event, target, key) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  try {
    const id = await storeImage(file);
    target[key] = id;
    await loadAssetUrl(id);
    scheduleSave();
  } catch (cause) {
    error.value = `图片保存失败：${cause.message}`;
  }
}

function openNewActivity() {
  const today = todayString();
  activityForm.value = {
    id: '',
    title: '',
    startDate: today,
    endDate: today,
    permanent: false,
    skipped: false,
    rerunCount: 0,
    budget: 0,
    actualSpend: 0,
    currency: '游戏货币',
    recharge: 0,
    note: '',
    tags: [],
    modules: []
  };
  editingActivity.value = true;
}

function openEditActivity(activity) {
  activityForm.value = cloneData(activity);
  activityForm.value.modules ||= [];
  activityForm.value.tags ||= [];
  editingActivity.value = true;
}

function addModule(category) {
  activityForm.value.modules ||= [];
  if (category === 'story') {
    activityForm.value.modules.push({
      moduleId: crypto.randomUUID(),
      moduleCategory: 'story',
      storySource: 'main',
      title: '',
      storyNote: '',
      charImages: [],
      sceneImages: []
    });
  } else {
    activityForm.value.modules.push({
      moduleId: crypto.randomUUID(),
      moduleCategory: 'collection',
      suitName: '',
      source: 'cardPool',
      pulls: 0,
      pityProgress: 0,
      tags: [],
      innerNote: '',
      cardOrientation: 'vertical',
      cropRows: 3,
      cropCols: 4,
      items: []
    });
  }
}

function addItem(module) {
  module.items ||= [];
  module.items.push({
    id: crypto.randomUUID(),
    name: '',
    character: '',
    imgUrl: '',
    owned: false,
    wishlist: false,
    rarity: '',
    acquiredAt: '',
    offBanner: false,
    duplicates: 0
  });
}

function moveWithin(list, index, offset) {
  const target = index + offset;
  if (target < 0 || target >= list.length) return;
  [list[index], list[target]] = [list[target], list[index]];
}

function setModuleTags(module, value) {
  module.tags = value.split(',').map(tag => tag.trim()).filter(Boolean);
}

function addGameTag() {
  const value = newTag.value.trim();
  if (!value || !activeGame.value) return;
  const id = activeGame.value.id;
  const tags = [...new Set([...(root.tags[id] || []), value])];
  root.tags[id] = tags;
  root.gameTags[id] = [...tags];
  newTag.value = '';
}

function removeGameTag(tag) {
  const id = activeGame.value?.id;
  if (!id) return;
  const tags = (root.tags[id] || []).filter(item => item !== tag);
  root.tags[id] = tags;
  root.gameTags[id] = [...tags];
}

function toggleExpand(id) {
  if (expandedIds.has(id)) expandedIds.delete(id);
  else expandedIds.add(id);
}

function toggleOwned(item) {
  item.owned = !item.owned;
  scheduleSave();
}

function toggleCardOrientation(activityId, module) {
  module.cardOrientation =
    module.cardOrientation === 'horizontal' ? 'vertical' : 'horizontal';
  const activity = (activities[activeGameId.value] || [])
    .find(item => item.id === activityId);
  if (activity) scheduleSave();
}

async function saveActivity() {
  if (!activityForm.value.title?.trim()) {
    error.value = '请填写活动名称。';
    return;
  }
  if (!activityForm.value.permanent &&
      (!activityForm.value.startDate ||
       !activityForm.value.endDate ||
       activityForm.value.endDate < activityForm.value.startDate)) {
    error.value = '请检查活动的开始和结束日期。';
    return;
  }
  const list = activities[activeGameId.value] ||= [];
  const activity = cloneData(activityForm.value);
  activity.title = activity.title.trim();
  activity.updatedAt = new Date().toISOString();
  const index = list.findIndex(item => item.id === activity.id && item.id);
  if (index >= 0) list[index] = activity;
  else {
    activity.id = `act_${crypto.randomUUID()}`;
    list.push(activity);
  }
  try {
    await persistNow();
    await hydrateImageUrls(activity);
    editingActivity.value = false;
    clearGridDrafts();
    error.value = '';
  } catch (cause) {
    error.value = `活动保存失败：${cause.message}`;
  }
}

async function uploadGalleryImages(event, module, key) {
  const files = [...(event.target.files || [])];
  event.target.value = '';
  if (!files.length) return;
  module[key] ||= [];
  try {
    for (const file of files) {
      const id = await storeImage(file);
      if (key === 'items') {
        module.items.push({
          id: crypto.randomUUID(),
          name: file.name.replace(/\.[^.]+$/, ''),
          character: '',
          imgUrl: id,
          owned: false,
          wishlist: false,
          rarity: '',
          acquiredAt: '',
          offBanner: false,
          duplicates: 0
        });
      } else {
        module[key].push({
          id: crypto.randomUUID(),
          name: file.name.replace(/\.[^.]+$/, ''),
          url: id
        });
      }
      await loadAssetUrl(id);
    }
    notice.value = `${files.length} 张图片已加入；保存活动后生效。`;
  } catch (cause) {
    error.value = `图片上传失败：${cause.message}`;
  }
}

async function recognizeText(file = ocrFile.value, targetModule = null) {
  if (!file) {
    ocrStatus.value = '请先选择图片；也可以直接手动填写套装名称。';
    return;
  }
  ocrStatus.value = '正在按需加载中文 OCR…';
  try {
    const { createWorker } = await import('tesseract.js');
    const worker = await createWorker('chi_sim');
    try {
      const result = await worker.recognize(file);
      const firstLine = (result.data.text || '')
        .split('\n')
        .map(line => line.trim())
        .find(Boolean);
      if (firstLine) {
        let collection = targetModule || activityForm.value.modules.find(
          module => module.moduleCategory === 'collection'
        );
        if (!collection) {
          addModule('collection');
          collection = activityForm.value.modules.at(-1);
        }
        if (!collection.suitName) collection.suitName = firstLine;
      }
      ocrStatus.value = firstLine
        ? `识别结果：${firstLine}（可手动修改）`
        : '没有识别到文字，请手动填写。';
    } finally {
      await worker.terminate();
    }
  } catch (cause) {
    ocrStatus.value = `OCR 加载或识别失败：${cause.message}。仍可手动填写。`;
  }
}

function clearGridPreview(draft) {
  for (const preview of draft.previews || []) URL.revokeObjectURL(preview.url);
  draft.previews = [];
}

function clearGridDraft(moduleId) {
  const draft = gridDrafts[moduleId];
  if (!draft) return;
  clearGridPreview(draft);
  if (draft.sourceUrl) URL.revokeObjectURL(draft.sourceUrl);
  delete gridDrafts[moduleId];
}

function clearGridDrafts() {
  for (const moduleId of Object.keys(gridDrafts)) clearGridDraft(moduleId);
}

function handleGridImageSelect(event, module) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  clearGridDraft(module.moduleId);
  if (!file.type.startsWith('image/')) {
    error.value = '请选择图片文件。';
    return;
  }
  if (file.size > 25 * 1024 * 1024) {
    error.value = '长截图不能超过 25MB。';
    return;
  }
  module.cropRows = Number(module.cropRows) || 3;
  module.cropCols = Number(module.cropCols) || 4;
  gridDrafts[module.moduleId] = {
    file,
    sourceUrl: URL.createObjectURL(file),
    previews: [],
    status: '已选择图片。设置行列并生成预览；确认前不会修改部件列表。',
    busy: false
  };
}

async function previewGridCut(module) {
  const draft = gridDrafts[module.moduleId];
  if (!draft?.file || draft.busy) return;
  draft.busy = true;
  draft.status = '正在生成切分预览…';
  clearGridPreview(draft);
  let bitmap;
  try {
    bitmap = await createImageBitmap(draft.file);
    const rects = gridCropRects(
      bitmap.width,
      bitmap.height,
      Number(module.cropRows),
      Number(module.cropCols)
    );
    for (const rect of rects) {
      const scale = Math.min(1, 900 / Math.max(rect.width, rect.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(rect.width * scale));
      canvas.height = Math.max(1, Math.round(rect.height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('浏览器无法创建切图画布');
      context.drawImage(
        bitmap,
        rect.x,
        rect.y,
        rect.width,
        rect.height,
        0,
        0,
        canvas.width,
        canvas.height
      );
      const blob = await canvasToBlob(canvas, 'image/jpeg', 0.88);
      draft.previews.push({
        blob,
        url: URL.createObjectURL(blob),
        number: draft.previews.length + 1
      });
    }
    draft.status =
      `预览已生成：${draft.previews.length} 格。确认后会追加为新部件；` +
      '已有部件、图片和拥有状态不会被覆盖。';
  } catch (cause) {
    clearGridPreview(draft);
    draft.status = `切分预览失败：${cause.message}。可以调整行列后重试或手动录入。`;
  } finally {
    bitmap?.close();
    draft.busy = false;
  }
}

async function confirmGridCut(module) {
  const draft = gridDrafts[module.moduleId];
  if (!draft?.previews?.length || draft.busy) return;
  const count = draft.previews.length;
  if (!window.confirm(
    `确认将 ${count} 张切图追加为新部件？现有部件及拥有状态保持不变。`
  )) return;

  draft.busy = true;
  draft.status = '正在保存切图到本机 IndexedDB…';
  try {
    const stored = draft.previews.map(preview => ({
      id: `img_${crypto.randomUUID()}`,
      blob: preview.blob
    }));
    await dbBatch(stored.map(image => ['assets', image.id, image.blob]));
    await Promise.all(stored.map(image => loadAssetUrl(image.id)));
    module.items ||= [];
    const start = module.items.length + 1;
    for (const [index, image] of stored.entries()) {
      module.items.push({
        id: crypto.randomUUID(),
        name: `部件 ${start + index}`,
        character: '',
        imgUrl: image.id,
        owned: false,
        wishlist: false,
        rarity: '',
        acquiredAt: '',
        offBanner: false,
        duplicates: 0
      });
    }
    clearGridPreview(draft);
    if (draft.sourceUrl) URL.revokeObjectURL(draft.sourceUrl);
    draft.file = null;
    draft.sourceUrl = '';
    draft.status =
      `已追加 ${count} 个新部件；旧部件及拥有状态未改动。` +
      '请保存活动以写入元数据。';
  } catch (cause) {
    draft.status = `切图保存失败：${cause.message}。现有部件未修改。`;
  } finally {
    draft.busy = false;
  }
}

async function recognizeGridText(module) {
  const draft = gridDrafts[module.moduleId];
  await recognizeText(draft?.file || null, module);
}

function openCenterCrop(image) {
  cropTarget.value = image;
  cropRatio.value = '1:1';
  cropStatus.value = '选择比例后生成预览；保存将创建新图片，不覆盖原图。';
  cropDialog.value = true;
}

function clearCenterCropPreview() {
  if (cropPreviewUrl.value) URL.revokeObjectURL(cropPreviewUrl.value);
  cropPreviewUrl.value = '';
  cropPreviewBlob.value = null;
}

async function previewCenterCrop() {
  if (!cropTarget.value || cropBusy.value) return;
  cropBusy.value = true;
  cropStatus.value = '正在生成居中裁剪预览…';
  clearCenterCropPreview();
  let bitmap;
  try {
    const source = await imageBlobFromValue(cropTarget.value.url);
    bitmap = await createImageBitmap(source);
    const ratios = { '1:1': 1, '16:9': 16 / 9, '9:16': 9 / 16, '3:4': 3 / 4 };
    const rect = centerCropRect(
      bitmap.width,
      bitmap.height,
      ratios[cropRatio.value] ?? null
    );
    const scale = Math.min(1, 1400 / Math.max(rect.width, rect.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(rect.width * scale));
    canvas.height = Math.max(1, Math.round(rect.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法创建裁剪画布');
    context.drawImage(
      bitmap,
      rect.x,
      rect.y,
      rect.width,
      rect.height,
      0,
      0,
      canvas.width,
      canvas.height
    );
    cropPreviewBlob.value = await canvasToBlob(canvas, 'image/jpeg', 0.88);
    cropPreviewUrl.value = URL.createObjectURL(cropPreviewBlob.value);
    cropStatus.value =
      '预览就绪。点击“保存为新图片”才会替换当前图库显示引用，原图 Blob 仍保留。';
  } catch (cause) {
    cropStatus.value = `居中裁剪失败：${cause.message}`;
  } finally {
    bitmap?.close();
    cropBusy.value = false;
  }
}

async function saveCenterCrop() {
  if (!cropTarget.value || !cropPreviewBlob.value || cropBusy.value) return;
  cropBusy.value = true;
  try {
    const id = await storeImage(cropPreviewBlob.value);
    await loadAssetUrl(id);
    cropTarget.value.originalUrl ||= cropTarget.value.url;
    cropTarget.value.url = id;
    notice.value = '居中裁剪副本已保存；原图仍在 IndexedDB。请保存活动以更新图库。';
    clearCenterCropPreview();
    cropDialog.value = false;
    cropTarget.value = null;
  } catch (cause) {
    cropStatus.value = `裁剪副本保存失败：${cause.message}；原图引用未改变。`;
  } finally {
    cropBusy.value = false;
  }
}

function closeCenterCrop() {
  clearCenterCropPreview();
  cropTarget.value = null;
  cropDialog.value = false;
}

function cancelActivityEdit() {
  editingActivity.value = false;
  clearGridDrafts();
  if (cropDialog.value) closeCenterCrop();
}

async function generatePoster(activity) {
  if (posterBusyId.value) return;
  posterBusyId.value = activity.id;
  error.value = '';
  let bitmap;
  try {
    const source = activity.bannerUrl || activeGame.value?.cover;
    if (!source) throw new Error('活动图和游戏封面都为空，无法生成海报。');
    const imageBlob = await imageBlobFromValue(source);
    try {
      bitmap = await createImageBitmap(imageBlob);
    } catch (cause) {
      throw new Error(`活动图片无法解码：${cause.message}`);
    }

    const canvas = document.createElement('canvas');
    canvas.width = 700;
    canvas.height = 880;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('浏览器无法创建海报画布。');
    const gradient = context.createLinearGradient(0, 0, 700, 880);
    gradient.addColorStop(0, '#fff5f8');
    gradient.addColorStop(1, '#f3f0fa');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 700, 880);
    context.fillStyle = '#fff';
    context.shadowColor = 'rgba(0,0,0,.1)';
    context.shadowBlur = 20;
    context.fillRect(40, 40, 620, 800);
    context.shadowBlur = 0;
    context.fillStyle = '#d83a6f';
    context.font = 'bold 24px sans-serif';
    context.fillText(`${activeGame.value?.name || 'GamerTimeline'} · 活动手帐`, 60, 90, 570);
    context.fillStyle = '#1e293b';
    context.font = 'bold 28px sans-serif';
    context.fillText(activity.title || '未命名活动', 60, 135, 570);
    context.fillStyle = '#64748b';
    context.font = '14px sans-serif';
    context.fillText(
      `时间：${activity.startDate || '常驻'} ~ ${activity.endDate || '不限'}`,
      60,
      168,
      570
    );
    const activitySummary = activityStats(activity);
    context.fillStyle = '#d83a6f';
    context.font = 'bold 16px sans-serif';
    context.fillText(
      `投入 ${activitySummary.pulls} 抽 · 收集 ${activitySummary.owned}/${activitySummary.total}`,
      60,
      200,
      570
    );
    const sourceRect = centerCropRect(bitmap.width, bitmap.height, 580 / 220);
    context.drawImage(
      bitmap,
      sourceRect.x,
      sourceRect.y,
      sourceRect.width,
      sourceRect.height,
      60,
      220,
      580,
      220
    );
    if (activitySummary.total > 0 && activitySummary.owned === activitySummary.total) {
      context.save();
      context.translate(550, 255);
      context.rotate(-15 * Math.PI / 180);
      context.fillStyle = '#fef3c7';
      context.strokeStyle = '#f59e0b';
      context.lineWidth = 3;
      context.fillRect(-65, -25, 130, 50);
      context.strokeRect(-65, -25, 130, 50);
      context.fillStyle = '#b45309';
      context.font = 'bold 16px sans-serif';
      context.textAlign = 'center';
      context.fillText('★ 完美收集', 0, 6);
      context.restore();
    }
    context.fillStyle = '#334155';
    context.font = '16px sans-serif';
    context.fillText(`预算 ${activitySummary.budget} · 实际消耗 ${activitySummary.actualSpend}`, 60, 490, 570);
    context.fillText(`充值 ${activitySummary.recharge} · 保底进度 ${activitySummary.pity}`, 60, 522, 570);
    context.fillStyle = '#94a3b8';
    context.font = '12px sans-serif';
    context.textAlign = 'center';
    context.fillText('GamerTimeline Hub · 沉淀每一个心动瞬间', 350, 800);

    const posterBlob = await canvasToBlob(canvas, 'image/png');
    if (posterBlob.size < 1024) throw new Error('海报文件异常或内容为空，已取消下载。');
    const url = URL.createObjectURL(posterBlob);
    const link = document.createElement('a');
    link.download = `${(activity.title || '活动').replace(/[\\/:*?"<>|]+/g, '_')}_成就手帐.png`;
    link.href = url;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice.value = '活动海报已生成并下载。';
  } catch (cause) {
    error.value = `海报生成失败，未下载空白海报：${cause.message}`;
  } finally {
    bitmap?.close();
    posterBusyId.value = '';
  }
}

function previewImage(value, title = '图片预览') {
  const url = imageUrl(value);
  if (url) imagePreview.value = { url, title };
}

function calendarMove(delta) {
  const [year, month] = calendarMonth.value.split('-').map(Number);
  const next = new Date(year, month - 1 + delta, 1);
  calendarMonth.value =
    `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
}

function exportDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('读取本地图片失败'));
    reader.readAsDataURL(blob);
  });
}

async function exportLocalBackup() {
  try {
    const copy = {
      games: cloneData(root.games),
      activities: cloneData(activities),
      gameTags: cloneData(root.gameTags || root.tags),
      exportedAt: new Date().toISOString()
    };
    async function inlineImages(value, field = '') {
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        if (
          imageFields.has(key) &&
          typeof child === 'string' &&
          child.startsWith('img_')
        ) {
          const blob = await dbGet('assets', child);
          if (!blob) throw new Error(`本机图片资源缺失：${child}`);
          value[key] = await exportDataUrl(blob);
        } else if (child && typeof child === 'object') {
          await inlineImages(child, key);
        }
      }
    }
    await inlineImages(copy);
    const file = new Blob([JSON.stringify(copy, null, 2)], {
      type: 'application/json'
    });
    const url = URL.createObjectURL(file);
    const link = document.createElement('a');
    link.href = url;
    link.download = `GamerTimeline_Backup_${todayString()}.json`;
    link.click();
    URL.revokeObjectURL(url);
    notice.value = '本地备份已生成。';
  } catch (cause) {
    error.value = `导出备份失败：${cause.message}`;
  }
}

async function chooseLegacyFile(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  legacyPreview.value = null;
  legacyStatus.value = '';
  if (!file) return;
  try {
    const parsed = JSON.parse(await file.text());
    const summary = inspectLegacyData(parsed);
    legacyPreview.value = { data: parsed, name: file.name, ...summary };
    legacyStatus.value =
      `只读预览：${summary.gameCount} 个游戏、${summary.activityCount} 个活动、` +
      `${summary.embeddedImages} 张内嵌图片、${summary.externalImages} 张外链图片。`;
  } catch (cause) {
    legacyStatus.value = `预览失败：${cause.message}`;
  }
}

async function confirmLegacyImport() {
  if (!legacyPreview.value || legacyBusy.value) return;
  const { data } = legacyPreview.value;
  if (!window.confirm(
    `将建立恢复点，然后用所选备份替换当前本机游戏和活动。` +
    `共 ${legacyPreview.value.gameCount} 个游戏、${legacyPreview.value.activityCount} 个活动。` +
    `只有全部图片成功保存后才会应用。继续吗？`
  )) return;

  legacyBusy.value = true;
  legacyStatus.value = '正在创建恢复点…';
  let migrationCommitted = false;
  try {
    const result = await importLegacyData({
      input: data,
      currentRoot: root,
      createSnapshot: () => createLocalSnapshot('迁移旧版 JSON 前'),
      onProgress: (done, total) => {
        legacyProgress.value = total ? `正在处理图片 ${done}/${total}` : '';
        legacyStatus.value = legacyProgress.value || '正在准备数据…';
      }
    });
    migrationCommitted = true;
    Object.assign(root, result.importedRoot);
    for (const id of Object.keys(activities)) delete activities[id];
    Object.assign(activities, result.importedActivities);
    for (const game of root.games) {
      activities[game.id] ||= [];
    }
    await hydrateImageUrls({ root, activities });
    legacyStatus.value =
      `迁移完成并已核对：${result.report.gameCount} 个游戏、` +
      `${result.report.activityCount} 个活动、` +
      `${result.report.imageReferences} 个不同图片引用。已保留旧版 gameTags、模块和未知字段。`;
    legacyPreview.value = null;
    legacyProgress.value = '';
  } catch (cause) {
    legacyStatus.value = migrationCommitted
      ? `迁移数据已保存，但刷新页面状态失败：${cause.message}。请重新载入页面核对。`
      : `迁移失败，当前游戏和活动未应用：${cause.message}`;
  } finally {
    legacyBusy.value = false;
  }
}

function localSyncData() {
  const { syncBase, syncSha, ...metadata } = cloneData(root);
  return {
    ...metadata,
    schemaVersion: 2,
    updatedAt: new Date().toISOString(),
    games: cloneData(root.games),
    activities: cloneData(activities),
    tags: cloneData(root.tags),
    gameTags: cloneData(root.gameTags || root.tags),
    assetPaths: cloneData(root.assetPaths || {})
  };
}

function validateSyncTarget() {
  const repo = syncRepo.value.trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) {
    throw new Error('请输入 owner/repo 格式的私有数据仓库。');
  }
  if (repo.toLowerCase() === 'vivianhe98/my-game-timeline') {
    throw new Error('已阻止连接旧仓库；请填写新的私有数据仓库。');
  }
  if (!syncToken.value.trim()) throw new Error('请在当前会话输入只读/读写所需 Token。');
  return { repo, token: syncToken.value.trim() };
}

function conflictForRemote(remote) {
  return describeRemoteConflict(
    root.syncSha,
    remote.sha,
    syncPreview.value?.source
  );
}

const syncConflict = computed(() =>
  syncPreview.value ? conflictForRemote(syncPreview.value) : ''
);

async function previewRemote(ref = '') {
  syncBusy.value = true;
  syncConflictOverride.value = false;
  syncStatus.value = '正在读取并验证云端数据…';
  try {
    const { repo, token } = validateSyncTarget();
    const remote = await fetchRemote(repo, token, ref);
    if (!remote.data) throw new Error('云端尚无数据文件。');
    syncPreview.value = {
      ...remote,
      source: ref ? 'history' : 'head',
      ref,
      diff: [
        `本机游戏/活动：${root.games.length} / ${allGameActivities.value.length}`,
        `云端游戏/活动：${remote.data.games.length} / ${
          Object.values(remote.data.activities).reduce((count, list) => count + list.length, 0)
        }`,
        `云端 SHA：${remote.sha || '未知'}`,
        `更新时间：${remote.data.updatedAt || '未知'}`
      ].join('\n')
    };
    syncStatus.value = '预览已就绪；尚未写入本机数据。';
  } catch (cause) {
    syncStatus.value = `拉取预览失败：${cause.message}`;
    syncPreview.value = null;
  } finally {
    syncBusy.value = false;
  }
}

async function applyRemotePreview() {
  if (!syncPreview.value || syncBusy.value) return;
  if (syncConflict.value && !syncConflictOverride.value) return;
  const source = syncPreview.value;
  const label = source.source === 'history' ? '所选历史版本' : '云端预览';
  if (!window.confirm(
    `将先建立本机恢复点，再把${label}应用到本机。此操作不向 GitHub 写入。继续吗？`
  )) return;

  syncBusy.value = true;
  syncStatus.value = '正在建立恢复点…';
  let applicationCommitted = false;
  try {
    const { repo, token } = validateSyncTarget();
    await createLocalSnapshot(`应用${label}前`);
    if (source.source === 'head') {
      const latest = await fetchRemote(repo, token);
      if (latest.sha !== source.sha) {
        throw new Error('预览后远端 SHA 再次变化；已停止应用，请重新预览。');
      }
    }

    const remote = cloneData(source.data);
    validateData(remote);
    const stagedAssets = [];
    const downloadedAssets = await downloadRemoteAssets({
      repo,
      token,
      data: remote,
      onProgress: (done, total) => {
        syncStatus.value = `正在读取私有图片 ${done}/${total}…`;
      }
    });
    for (const [id, downloaded] of downloadedAssets) {
      const existing = await dbGet('assets', id);
      if (existing && !(await blobsEqual(existing, downloaded))) {
        throw new Error('本机存在同 ID 但内容不同的图片，已拦截覆盖以保护恢复点。');
      }
      if (!existing) stagedAssets.push([id, downloaded]);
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

    const importedRoot = {
      ...remote,
      syncSha: source.sha,
      syncBase: cloneData(remote)
    };
    const entries = stagedAssets.map(([id, blob]) => ['assets', id, blob]);
    entries.push(['meta', 'root', importedRoot]);
    for (const [id, list] of Object.entries(remote.activities)) {
      entries.push(['activities', id, list]);
    }
    const remoteIds = new Set([
      ...Object.keys(remote.activities),
      ...remote.games.map(game => game.id)
    ]);
    for (const id of await dbKeys('activities')) {
      if (!remoteIds.has(id)) entries.push(['activities', id, undefined, 'delete']);
    }
    for (const game of remote.games) {
      if (!Object.hasOwn(remote.activities, game.id)) {
        entries.push(['activities', game.id, []]);
      }
    }
    await dbBatch(entries);
    applicationCommitted = true;
    Object.assign(root, importedRoot);
    for (const id of Object.keys(activities)) delete activities[id];
    Object.assign(activities, remote.activities);
    for (const game of root.games) activities[game.id] ||= [];
    await hydrateImageUrls({ root, activities });
    syncStatus.value =
      `应用完成：${root.games.length} 个游戏、` +
      `${allGameActivities.value.length} 个活动、${stagedAssets.length} 张私有图片已核对。`;
    syncConflictOverride.value = false;
  } catch (cause) {
    syncStatus.value = applicationCommitted
      ? `云端数据已写入本机，但刷新页面状态失败：${cause.message}。请重新载入页面核对。`
      : `应用失败，本机游戏和活动未更改：${cause.message}`;
  } finally {
    syncBusy.value = false;
  }
}

async function pushLocalData() {
  if (syncBusy.value) return;
  syncBusy.value = true;
  syncStatus.value = '正在检查云端 SHA…';
  let remoteCommitted = false;
  try {
    const { repo, token } = validateSyncTarget();
    const remote = await fetchRemote(repo, token);
    if ((remote.sha || null) !== (root.syncSha || null)) {
      throw new Error(
        '云端 SHA 与本机基线不同；为保护已有数据，已拦截推送。请先预览并核对云端版本。'
      );
    }
    await createLocalSnapshot('推送私有仓库前');
    const payload = localSyncData();
    const ids = imageIdsIn(payload);
    syncStatus.value = `正在同步私有图片 0/${ids.length}…`;
    const { payload: uploadedPayload, sha } = await pushWithAssets({
      repo,
      token,
      data: payload,
      assetIds: ids,
      loadAsset: id => dbGet('assets', id),
      expectedSha: remote.sha,
      onProgress: (done, total) => {
        syncStatus.value = `正在同步私有图片 ${done}/${total}…`;
      }
    });
    remoteCommitted = true;
    root.assetPaths = uploadedPayload.assetPaths;
    root.syncSha = sha;
    root.syncBase = cloneData(uploadedPayload);
    root.updatedAt = uploadedPayload.updatedAt;
    await persistNow();
    syncStatus.value = `推送完成，云端 SHA：${sha}`;
  } catch (cause) {
    syncStatus.value = remoteCommitted
      ? `云端数据已提交，但本机同步状态保存失败：${cause.message}。请重新拉取并核对。`
      : `推送失败：${cause.message}`;
  } finally {
    syncBusy.value = false;
  }
}

async function loadSyncHistory() {
  syncBusy.value = true;
  syncStatus.value = '正在读取数据文件历史版本…';
  try {
    const { repo, token } = validateSyncTarget();
    const history = await fetchHistory(repo, token);
    syncHistory.value = history.map(item => ({
      sha: item.sha,
      message: item.commit?.message || '未命名版本',
      date: item.commit?.author?.date || item.commit?.committer?.date || ''
    }));
    syncStatus.value = `找到 ${syncHistory.value.length} 个历史版本。`;
  } catch (cause) {
    syncStatus.value = `历史版本读取失败：${cause.message}`;
  } finally {
    syncBusy.value = false;
  }
}

async function loadLocalSnapshots() {
  try {
    localSnapshots.value = await listSnapshots();
    restoreDialog.value = true;
  } catch (cause) {
    error.value = `读取恢复点失败：${cause.message}`;
  }
}

async function restoreLocalSnapshot(snapshot) {
  if (!window.confirm(`将从恢复点「${snapshot.reason}」恢复本机数据。继续吗？`)) return;
  try {
    const data = snapshot.data;
    const restoredRoot = cloneData(data.root);
    const restoredActivities = cloneData(data.activities);
    const entries = [['meta', 'root', restoredRoot]];
    for (const [id, list] of Object.entries(restoredActivities)) {
      entries.push(['activities', id, list]);
    }
    const restoredIds = new Set(Object.keys(restoredActivities));
    for (const id of await dbKeys('activities')) {
      if (!restoredIds.has(id)) entries.push(['activities', id, undefined, 'delete']);
    }
    await dbBatch(entries);
    Object.assign(root, restoredRoot);
    for (const id of Object.keys(activities)) delete activities[id];
    Object.assign(activities, restoredActivities);
    await hydrateImageUrls({ root, activities });
    restoreDialog.value = false;
    notice.value = '已从恢复点恢复本机数据。';
  } catch (cause) {
    error.value = `恢复失败：${cause.message}`;
  }
}

onMounted(async () => {
  try {
    const savedRoot = await dbGet('meta', 'root');
    if (savedRoot) {
      Object.assign(root, savedRoot);
      root.tags ||= cloneData(root.gameTags || defaultTags);
      root.gameTags ||= cloneData(root.tags);
      root.assetPaths ||= {};
    }
    const ids = new Set([
      ...root.games.map(game => game.id),
      ...await dbKeys('activities')
    ]);
    for (const id of ids) activities[id] = (await dbGet('activities', id)) || [];
    await hydrateImageUrls({ root, activities });
    ready.value = true;
  } catch (cause) {
    error.value = `读取本机数据失败：${cause.message}`;
  }
});

onBeforeUnmount(() => {
  clearTimeout(saveTimer);
  for (const url of Object.values(assetUrls)) URL.revokeObjectURL(url);
  clearGridDrafts();
  clearCenterCropPreview();
});

function trapDialogFocus(event) {
  if (event.key !== 'Tab') return;
  const dialog = event.currentTarget;
  const controls = [...dialog.querySelectorAll(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]'
  )].filter(element => element.offsetParent !== null);
  if (!controls.length) return;
  const first = controls[0];
  const last = controls.at(-1);
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
</script>

<template>
  <div class="app">
    <div
      v-if="activeGame && currentBackground"
      class="activity-wallpaper"
      :style="{ backgroundImage: `url('${currentBackground}')` }"
      aria-hidden="true"
    ></div>

    <header class="topbar">
      <div class="topbar-actions">
        <button v-if="activeGame" @click="activeGameId = ''">← 返回游戏大厅</button>
        <h1>{{ activeGame ? `${activeGame.name} · 活动资产手帐` : 'GamerTimeline Hub' }}</h1>
      </div>
      <div class="topbar-actions">
        <button @click="syncDialog = true">☁ 私有同步</button>
        <button v-if="activeGame" class="primary-button" @click="openNewActivity">
          ＋新增活动
        </button>
        <button v-else class="primary-button" @click="openGameEditor()">
          ＋新增游戏
        </button>
      </div>
    </header>

    <main class="main">
      <p v-if="error" class="panel alert" role="alert">
        {{ error }}
        <button class="dismiss-button" aria-label="关闭错误提示" @click="error = ''">×</button>
      </p>
      <p v-if="notice" class="panel notice" role="status">
        {{ notice }}
        <button class="dismiss-button" aria-label="关闭提示" @click="notice = ''">×</button>
      </p>
      <p v-if="!ready" class="panel" role="status">正在读取本机数据…</p>

      <template v-else-if="!activeGame">
        <section class="panel hero">
          <div>
            <p class="eyebrow">COLLECT · REMEMBER · REVIEW</p>
            <h2>选择要回顾的游戏档案</h2>
            <p>活动时间轴、套装与卡面收藏、剧情相册和预算统计都保存在本机。</p>
          </div>
          <div class="hero-actions">
            <button @click="exportLocalBackup">导出本地 JSON 备份</button>
            <button @click="loadLocalSnapshots">恢复点</button>
          </div>
        </section>

        <section class="game-grid" aria-label="游戏列表">
          <article v-for="game in root.games" :key="game.id" class="game-card">
            <button class="game-open" :aria-label="`打开${game.name}`" @click="openGame(game)">
              <img
                v-if="imageUrl(game.cover)"
                :src="imageUrl(game.cover)"
                :alt="`${game.name}封面`"
                @error="imageFailed($event, game.cover)"
              />
              <div v-else class="cover-placeholder">✧</div>
              <div class="game-card-body">
                <strong>{{ game.name }}</strong>
                <p>{{ (activities[game.id] || []).length }} 个活动</p>
              </div>
            </button>
            <button class="game-edit" :aria-label="`编辑${game.name}`" @click="openGameEditor(game)">
              ✎ 编辑游戏 / 封面
            </button>
          </article>
        </section>

        <section class="panel legacy-panel">
          <h2>旧版 JSON 迁移</h2>
          <p>
            先选择文件进行只读预览；只有再次确认后才建立恢复点并迁移。
            图片下载或保存有任何失败都会中止，不会应用不完整活动。
          </p>
          <label class="file-button">
            选择旧版 JSON 文件
            <input type="file" accept=".json,application/json" @change="chooseLegacyFile" />
          </label>
          <p v-if="legacyStatus" class="status-text" role="status">{{ legacyStatus }}</p>
          <p v-if="legacyProgress" class="status-text">{{ legacyProgress }}</p>
          <section v-if="legacyPreview" class="legacy-preview">
            <h3>只读预览 · {{ legacyPreview.name }}</h3>
            <p>
              {{ legacyPreview.gameCount }} 个游戏 · {{ legacyPreview.activityCount }} 个活动 ·
              {{ legacyPreview.embeddedImages }} 张内嵌图片 ·
              {{ legacyPreview.externalImages }} 张外链图片
            </p>
            <p class="warning-text">
              确认后将替换当前本机游戏与活动；迁移前会创建恢复点。
              不会自动访问旧仓库或读取浏览器旧数据。
            </p>
            <button
              class="primary-button"
              :disabled="legacyBusy"
              @click="confirmLegacyImport"
            >{{ legacyBusy ? '迁移中…' : '确认迁移并替换本机数据' }}</button>
          </section>
        </section>
      </template>

      <template v-else>
        <section class="summary panel">
          <div>
            <p class="eyebrow">ACTIVITY TIMELINE</p>
            <h2>{{ activeGame.name }} · 活动编年</h2>
            <p>大活动按开始时间倒序；图片、标签、模块和未知字段随数据保留。</p>
          </div>
          <div class="summary-numbers">
            <div><strong>{{ stats.activities }}</strong><span>活动</span></div>
            <div><strong>{{ stats.ongoing }}</strong><span>进行中</span></div>
            <div><strong>{{ stats.pulls }}</strong><span>抽数</span></div>
            <div><strong>{{ stats.actualSpend }}</strong><span>实际消耗</span></div>
          </div>
        </section>

        <section v-if="overlappingActivities.length" class="panel overlap-warning" role="status">
          <strong>活动时间重叠提示</strong>
          <ul>
            <li v-for="([first, second], index) in overlappingActivities" :key="`${first.id}-${second.id}-${index}`">
              {{ first.title }}（{{ first.startDate }}—{{ first.endDate }}）与
              {{ second.title }}（{{ second.startDate }}—{{ second.endDate }}）时间重叠
            </li>
          </ul>
        </section>

        <section class="toolbar panel">
          <input v-model="search" aria-label="搜索活动" placeholder="搜索活动、套装、卡面、剧情或标签" />
          <select v-model="activityFilter" aria-label="按活动状态筛选">
            <option value="all">全部活动状态</option>
            <option value="upcoming">未开始 / 即将开启</option>
            <option value="active">进行中</option>
            <option value="ending">即将结束</option>
            <option value="ended">已结束</option>
            <option value="rerun">复刻</option>
            <option value="permanent">常驻</option>
            <option value="skipped">已跳过</option>
          </select>
          <select v-model="sourceFilter" aria-label="按来源筛选">
            <option value="all">全部来源</option>
            <option value="cardPool">卡池</option>
            <option value="topUp">累充</option>
            <option value="free">免费</option>
          </select>
          <select v-model="collectionFilter" aria-label="按收集状态筛选">
            <option value="all">全部收集进度</option>
            <option value="completed">已全部获取</option>
            <option value="inProgress">仍在收集</option>
          </select>
          <select v-if="characters.length" v-model="characterFilter" aria-label="按角色筛选">
            <option value="all">全部角色</option>
            <option v-for="character in characters" :key="character" :value="character">
              {{ character }}
            </option>
          </select>
          <button @click="layout = layout === 'vertical' ? 'horizontal' : 'vertical'">
            {{ layout === 'vertical' ? '横向卷轴' : '竖向鱼骨' }}
          </button>
          <button @click="viewMode = viewMode === 'timeline' ? 'calendar' : 'timeline'">
            {{ viewMode === 'timeline' ? '日历视图' : '活动时间轴' }}
          </button>
          <button @click="statsDialog = true">统计分析</button>
          <button @click="tagsDialog = true">标签管理</button>
          <button @click="exportLocalBackup">导出备份</button>
          <button @click="loadLocalSnapshots">恢复点</button>
        </section>

        <section v-if="viewMode === 'calendar'" class="panel calendar-panel">
          <div class="calendar-heading">
            <button aria-label="上个月" @click="calendarMove(-1)">←</button>
            <h2>{{ calendarMonth }}</h2>
            <button aria-label="下个月" @click="calendarMove(1)">→</button>
          </div>
          <div class="calendar-grid calendar-weekdays">
            <strong v-for="day in ['日', '一', '二', '三', '四', '五', '六']" :key="day">{{ day }}</strong>
          </div>
          <div class="calendar-grid">
            <div
              v-for="(cell, index) in monthCells"
              :key="cell?.date || `empty-${index}`"
              class="calendar-cell"
              :class="{ today: cell?.date === todayString() }"
            >
              <template v-if="cell">
                <strong>{{ cell.day }}</strong>
                <button
                  v-for="activity in cell.events"
                  :key="activity.id"
                  :title="`${activity.title} · ${activity.startDate || '常驻'}—${activity.endDate || '不限'}`"
                  @click="toggleExpand(activity.id)"
                >{{ activity.title }}</button>
              </template>
            </div>
          </div>
        </section>

        <p v-else-if="!filteredActivities.length" class="panel">
          暂无符合筛选条件的活动记录。
        </p>
        <div v-else class="timeline" :class="layout">
          <article
            v-for="(activity, index) in filteredActivities"
            :id="`activity-${activity.id}`"
            :key="activity.id"
            class="activity-wrap"
            :class="{ right: index % 2 === 1 }"
          >
            <div class="activity-card panel">
              <button
                class="activity-cover"
                :aria-expanded="expandedIds.has(activity.id)"
                @click="toggleExpand(activity.id)"
              >
                <img
                  v-if="imageUrl(activity.bannerUrl)"
                  :src="imageUrl(activity.bannerUrl)"
                  :alt="`${activity.title}活动图`"
                  @error="imageFailed($event, activity.bannerUrl)"
                />
                <span class="cover-content">
                  <small>{{ activity.startDate || '常驻' }} — {{ activity.endDate || '不限' }}</small>
                  <strong>{{ activity.title }}</strong>
                  <span>{{ activity.modules?.length || 0 }} 个子模块 · 点击展开</span>
                </span>
              </button>
              <div class="activity-body">
                <div class="badges">
                  <span class="status" :class="statusOf(activity).key">{{ statusOf(activity).text }}</span>
                  <span v-if="Number(activity.rerunCount) > 0" class="status rerun">
                    复刻 {{ activity.rerunCount }} 次
                  </span>
                  <span v-for="tag in activity.tags || []" :key="tag" class="tag">#{{ tag }}</span>
                </div>
                <p class="activity-summary">
                  获取 {{ activityStats(activity).owned }}/{{ activityStats(activity).total }}
                  · {{ activityStats(activity).pulls }} 抽
                  · 预算 {{ activityStats(activity).budget }} / 实际 {{ activityStats(activity).actualSpend }}
                  {{ activity.currency || '' }}
                </p>
                <div class="button-row">
                  <button @click="openEditActivity(activity)">编辑</button>
                  <button
                    :disabled="posterBusyId === activity.id"
                    @click="generatePoster(activity)"
                  >{{ posterBusyId === activity.id ? '生成海报中…' : '生成并下载海报' }}</button>
                  <button @click="toggleExpand(activity.id)">
                    {{ expandedIds.has(activity.id) ? '收起模块' : '展开模块' }}
                  </button>
                </div>
                <div v-if="expandedIds.has(activity.id)" class="modules">
                  <section
                    v-for="module in activity.modules || []"
                    :key="module.moduleId"
                    class="module"
                  >
                    <template v-if="module.moduleCategory === 'collection'">
                      <div class="module-heading">
                        <div>
                          <span class="status source-tag" :class="module.source">
                            {{ module.source === 'topUp' ? '累充' : module.source === 'free' ? '免费' : '卡池' }}
                          </span>
                          <strong>{{ module.suitName || '未命名套装 / 卡池' }}</strong>
                          <span v-for="tag in module.tags || []" :key="tag" class="tag">#{{ tag }}</span>
                        </div>
                        <div class="button-row">
                          <span>{{ (module.items || []).filter(item => item.owned).length }} / {{ module.items?.length || 0 }}</span>
                          <button
                            v-if="activeGame.type === 'card'"
                            @click="toggleCardOrientation(activity.id, module)"
                          >{{ module.cardOrientation === 'horizontal' ? '切换竖版卡面' : '切换横版卡面' }}</button>
                          <button
                            v-if="imageUrl(module.bgImage)"
                            @click="previewImage(module.bgImage, `${module.suitName || '卡池'}背景图`)"
                          >预览背景图</button>
                        </div>
                      </div>
                      <img
                        v-if="imageUrl(module.bgImage)"
                        class="module-background"
                        :src="imageUrl(module.bgImage)"
                        :alt="`${module.suitName || '活动'}背景图`"
                        @error="imageFailed($event, module.bgImage)"
                      />
                      <p>
                        {{ module.pulls || 0 }} 抽 · 保底进度 {{ module.pityProgress || 0 }}
                        · {{ module.innerNote || '暂无备注' }}
                      </p>
                      <div class="item-grid">
                        <article v-for="item in module.items || []" :key="item.id" class="collect-item">
                          <button
                            class="item-image"
                            :class="{
                              owned: item.owned,
                              horizontal: module.cardOrientation === 'horizontal' && activeGame.type === 'card',
                              vertical: module.cardOrientation !== 'horizontal' && activeGame.type === 'card'
                            }"
                            :aria-label="`${item.owned ? '取消获取' : '标记获取'}${item.name || '收藏项'}`"
                            :aria-pressed="!!item.owned"
                            @click="toggleOwned(item)"
                          >
                            <img
                              v-if="imageUrl(item.imgUrl)"
                              :src="imageUrl(item.imgUrl)"
                              :alt="item.name || '收藏项图片'"
                              @error="imageFailed($event, item.imgUrl)"
                            />
                            <span v-else>◇</span>
                            <span class="owned-mark">{{ item.owned ? '✓' : '○' }}</span>
                          </button>
                          <button
                            v-if="imageUrl(item.imgUrl)"
                            class="preview-button"
                            @click="previewImage(item.imgUrl, item.name || '收藏项预览')"
                          >预览图片</button>
                          <span>{{ item.name || '未命名' }}</span>
                          <small>{{ item.character }} {{ item.rarity }}</small>
                          <small v-if="item.wishlist">♡ 愿望单</small>
                          <small v-if="item.offBanner">歪卡 · 重复 {{ item.duplicates || 0 }}</small>
                          <small v-if="item.acquiredAt">获取于 {{ item.acquiredAt }}</small>
                        </article>
                      </div>
                    </template>
                    <template v-else>
                      <h3>{{ module.title || '剧情记录' }}</h3>
                      <p class="story-note">{{ module.storyNote }}</p>
                      <div v-for="key in ['charImages', 'sceneImages']" :key="key" class="story-gallery">
                        <h4>{{ key === 'charImages' ? '人物图库' : '剧情名场面' }}</h4>
                        <div class="story-images">
                          <figure v-for="image in module[key] || []" :key="image.id">
                            <button @click="previewImage(image.url, image.name || '剧情图片预览')">
                              <img
                                v-if="imageUrl(image.url)"
                                :src="imageUrl(image.url)"
                                :alt="image.name || '剧情图片'"
                                @error="imageFailed($event, image.url)"
                              />
                            </button>
                            <button
                              v-if="image.originalUrl"
                              class="preview-button"
                              @click="previewImage(image.originalUrl, `${image.name || '剧情图片'} · 原图`)"
                            >查看原图</button>
                            <figcaption>{{ image.name || '未命名图片' }}</figcaption>
                          </figure>
                        </div>
                      </div>
                    </template>
                  </section>
                </div>
              </div>
            </div>
          </article>
        </div>
      </template>
    </main>

    <div v-if="editingGame" class="modal-backdrop" @click.self="editingGame = false">
      <section
        class="dialog panel"
        role="dialog"
        aria-modal="true"
        aria-label="编辑游戏"
        tabindex="-1"
        @keydown.esc="editingGame = false"
        @keydown="trapDialogFocus"
      >
        <div class="dialog-head">
          <h2>{{ gameForm.id ? '编辑游戏 / 封面' : '新增游戏' }}</h2>
          <button aria-label="关闭" @click="editingGame = false">×</button>
        </div>
        <label>游戏名称<input v-model="gameForm.name" autocomplete="off" /></label>
        <label>收集类型
          <select v-model="gameForm.type">
            <option value="suit">套装 / 部件</option>
            <option value="card">卡面 / 思绪</option>
          </select>
        </label>
        <label class="file-button">选择封面图片
          <input type="file" accept="image/*" @change="uploadImage($event, gameForm, 'cover')" />
        </label>
        <div v-if="imageUrl(gameForm.cover)" class="form-image-preview">
          <img :src="imageUrl(gameForm.cover)" alt="封面预览" />
          <button @click="previewImage(gameForm.cover, `${gameForm.name}封面预览`)">预览封面</button>
        </div>
        <div class="button-row">
          <button @click="editingGame = false">取消</button>
          <button class="primary-button" @click="saveGame">保存游戏</button>
        </div>
      </section>
    </div>

    <div v-if="editingActivity" class="modal-backdrop" @click.self="cancelActivityEdit">
      <section
        class="dialog panel wide"
        role="dialog"
        aria-modal="true"
        aria-label="编辑活动"
        tabindex="-1"
        @keydown.esc="cancelActivityEdit"
        @keydown="trapDialogFocus"
      >
        <div class="dialog-head">
          <h2>{{ activityForm.id ? '编辑活动' : '新增活动' }}</h2>
          <button aria-label="关闭" @click="cancelActivityEdit">×</button>
        </div>
        <div class="form-grid">
          <label>活动标题<input v-model="activityForm.title" /></label>
          <div class="form-row">
            <label>开始日期<input v-model="activityForm.startDate" type="date" /></label>
            <label>结束日期<input v-model="activityForm.endDate" type="date" :disabled="activityForm.permanent" /></label>
          </div>
          <div class="form-row">
            <label class="inline-label"><input v-model="activityForm.permanent" type="checkbox" />常驻</label>
            <label class="inline-label"><input v-model="activityForm.skipped" type="checkbox" />已跳过</label>
            <label>复刻次数<input v-model.number="activityForm.rerunCount" type="number" min="0" /></label>
          </div>
          <div class="form-row">
            <label>预算<input v-model.number="activityForm.budget" type="number" min="0" /></label>
            <label>实际货币消耗<input v-model.number="activityForm.actualSpend" type="number" min="0" /></label>
            <label>货币名称<input v-model="activityForm.currency" placeholder="游戏货币" /></label>
            <label>充值金额<input v-model.number="activityForm.recharge" type="number" min="0" /></label>
          </div>
          <label>活动标签（用逗号分隔）
            <input
              :value="(activityForm.tags || []).join(', ')"
              @change="activityForm.tags = $event.target.value.split(',').map(tag => tag.trim()).filter(Boolean)"
            />
          </label>
          <label>活动主图
            <input type="file" accept="image/*" @change="uploadImage($event, activityForm, 'bannerUrl')" />
          </label>
          <div v-if="imageUrl(activityForm.bannerUrl)" class="form-image-preview">
            <img :src="imageUrl(activityForm.bannerUrl)" alt="活动主图预览" />
            <button @click="previewImage(activityForm.bannerUrl, '活动主图预览')">预览活动图</button>
          </div>
          <label>备忘<textarea v-model="activityForm.note" rows="3"></textarea></label>

          <div class="button-row module-actions">
            <button @click="addModule('collection')">＋收集模块</button>
            <button @click="addModule('story')">＋剧情模块</button>
          </div>
          <section class="ocr-panel">
            <strong>按需 OCR（可选）</strong>
            <p>仅在点击识别时加载 OCR；失败时仍可手动填写套装名称。</p>
            <input type="file" accept="image/*" @change="ocrFile = $event.target.files?.[0] || null" />
            <button @click="recognizeText">识别图片文字</button>
            <p role="status">{{ ocrStatus }}</p>
          </section>

          <section
            v-for="(module, moduleIndex) in activityForm.modules || []"
            :key="module.moduleId"
            class="editor-module"
          >
            <div class="module-heading">
              <strong>{{ module.moduleCategory === 'collection' ? '收集模块' : '剧情模块' }} {{ moduleIndex + 1 }}</strong>
              <div class="button-row">
                <button :disabled="moduleIndex === 0" @click="moveWithin(activityForm.modules, moduleIndex, -1)">上移</button>
                <button :disabled="moduleIndex === activityForm.modules.length - 1" @click="moveWithin(activityForm.modules, moduleIndex, 1)">下移</button>
                <button @click="activityForm.modules.splice(moduleIndex, 1)">删除模块</button>
              </div>
            </div>
            <template v-if="module.moduleCategory === 'collection'">
              <label>套装 / 卡池名称<input v-model="module.suitName" /></label>
              <div class="form-row">
                <label>来源
                  <select v-model="module.source">
                    <option value="cardPool">卡池</option>
                    <option value="topUp">累充</option>
                    <option value="free">免费</option>
                  </select>
                </label>
                <label>抽数<input v-model.number="module.pulls" type="number" min="0" /></label>
                <label>保底进度<input v-model.number="module.pityProgress" type="number" min="0" /></label>
                <label>卡面方向
                  <select v-model="module.cardOrientation">
                    <option value="vertical">竖版</option>
                    <option value="horizontal">横版</option>
                  </select>
                </label>
              </div>
              <label>来源标签（逗号分隔）
                <input
                  :value="(module.tags || []).join(', ')"
                  @change="setModuleTags(module, $event.target.value)"
                />
              </label>
              <label>卡池 / 子模块背景图
                <input type="file" accept="image/*" @change="uploadImage($event, module, 'bgImage')" />
              </label>
              <div v-if="imageUrl(module.bgImage)" class="form-image-preview">
                <img :src="imageUrl(module.bgImage)" alt="子模块背景图预览" />
                <button @click="previewImage(module.bgImage, '子模块背景图预览')">预览背景图</button>
              </div>
              <section class="grid-crop-panel">
                <h4>套装长截图切分</h4>
                <p>先设置网格并生成预览；只有明确确认后才会追加新部件，不会覆盖已有图片或拥有状态。</p>
                <label>选择长截图
                  <input type="file" accept="image/*" @change="handleGridImageSelect($event, module)" />
                </label>
                <div v-if="gridDrafts[module.moduleId]" class="grid-crop-controls">
                  <img
                    class="grid-source-preview"
                    :src="gridDrafts[module.moduleId].sourceUrl"
                    alt="待切分长截图预览"
                  />
                  <div class="form-row">
                    <label>行数
                      <input v-model.number="module.cropRows" type="number" min="1" max="10" />
                    </label>
                    <label>列数
                      <input v-model.number="module.cropCols" type="number" min="1" max="10" />
                    </label>
                  </div>
                  <div class="button-row">
                    <button
                      :disabled="gridDrafts[module.moduleId].busy"
                      @click="previewGridCut(module)"
                    >生成切分预览</button>
                    <button
                      :disabled="gridDrafts[module.moduleId].busy || !gridDrafts[module.moduleId].file"
                      @click="recognizeGridText(module)"
                    >OCR 识别套装名（按需）</button>
                  </div>
                  <p role="status">{{ gridDrafts[module.moduleId].status }}</p>
                  <p role="status">{{ ocrStatus }}</p>
                  <div v-if="gridDrafts[module.moduleId].previews.length" class="grid-crop-preview">
                    <figure v-for="preview in gridDrafts[module.moduleId].previews" :key="preview.number">
                      <img :src="preview.url" :alt="`第 ${preview.number} 格切图预览`" />
                      <figcaption>第 {{ preview.number }} 格</figcaption>
                    </figure>
                  </div>
                  <button
                    v-if="gridDrafts[module.moduleId].previews.length"
                    class="primary-button"
                    :disabled="gridDrafts[module.moduleId].busy"
                    @click="confirmGridCut(module)"
                  >确认追加 {{ gridDrafts[module.moduleId].previews.length }} 个部件</button>
                </div>
              </section>
              <div class="button-row">
                <button @click="addItem(module)">＋添加部件 / 卡面</button>
                <label class="file-button">批量上传卡面
                  <input type="file" multiple accept="image/*" @change="uploadGalleryImages($event, module, 'items')" />
                </label>
              </div>
              <article v-for="(item, itemIndex) in module.items || []" :key="item.id" class="item-editor">
                <div class="item-editor-image">
                  <img v-if="imageUrl(item.imgUrl)" :src="imageUrl(item.imgUrl)" :alt="item.name || '收藏项图片'" />
                  <span v-else>无图</span>
                  <label class="file-button">上传 / 更换
                    <input type="file" accept="image/*" @change="uploadImage($event, item, 'imgUrl')" />
                  </label>
                  <button v-if="imageUrl(item.imgUrl)" @click="previewImage(item.imgUrl, item.name || '收藏项预览')">预览图片</button>
                </div>
                <div class="item-fields">
                  <label>名称<input v-model="item.name" /></label>
                  <label>角色<input v-model="item.character" /></label>
                  <div class="form-row">
                    <label>稀有度<input v-model="item.rarity" placeholder="SSR / UR / 5星" /></label>
                    <label>获取日期<input v-model="item.acquiredAt" type="date" /></label>
                  </div>
                  <div class="form-row">
                    <label>重复次数<input v-model.number="item.duplicates" type="number" min="0" /></label>
                    <label class="inline-label"><input v-model="item.offBanner" type="checkbox" />歪卡</label>
                    <label class="inline-label"><input v-model="item.wishlist" type="checkbox" />愿望单</label>
                    <label class="inline-label"><input v-model="item.owned" type="checkbox" />已获取</label>
                  </div>
                  <div class="button-row">
                    <button :disabled="itemIndex === 0" @click="moveWithin(module.items, itemIndex, -1)">上移</button>
                    <button :disabled="itemIndex === module.items.length - 1" @click="moveWithin(module.items, itemIndex, 1)">下移</button>
                    <button @click="module.items.splice(itemIndex, 1)">删除</button>
                  </div>
                </div>
              </article>
              <label>模块备忘<textarea v-model="module.innerNote" rows="2"></textarea></label>
            </template>
            <template v-else>
              <div class="form-row">
                <label>剧情标题<input v-model="module.title" /></label>
                <label>来源
                  <select v-model="module.storySource">
                    <option value="main">主线</option>
                    <option value="event">活动</option>
                  </select>
                </label>
              </div>
              <label>剧情图文 / 心得<textarea v-model="module.storyNote" rows="4"></textarea></label>
              <div class="form-row">
                <label>人物图片
                  <input type="file" multiple accept="image/*" @change="uploadGalleryImages($event, module, 'charImages')" />
                </label>
                <label>剧情图片
                  <input type="file" multiple accept="image/*" @change="uploadGalleryImages($event, module, 'sceneImages')" />
                </label>
              </div>
              <div v-for="key in ['charImages', 'sceneImages']" :key="key" class="story-editor-gallery">
                <h4>{{ key === 'charImages' ? '人物图库' : '剧情图库' }}</h4>
                <div v-for="(image, index) in module[key] || []" :key="image.id" class="gallery-editor-row">
                  <img v-if="imageUrl(image.url)" :src="imageUrl(image.url)" :alt="image.name || '剧情图片'" />
                  <label>名称<input v-model="image.name" /></label>
                  <button @click="previewImage(image.url, image.name || '剧情图片预览')">预览</button>
                  <button
                    v-if="image.originalUrl"
                    @click="previewImage(image.originalUrl, `${image.name || '剧情图片'} · 原图`)"
                  >原图</button>
                  <button @click="openCenterCrop(image)">居中裁剪</button>
                  <button :disabled="index === 0" @click="moveWithin(module[key], index, -1)">上移</button>
                  <button :disabled="index === module[key].length - 1" @click="moveWithin(module[key], index, 1)">下移</button>
                  <button @click="module[key].splice(index, 1)">删除</button>
                </div>
              </div>
            </template>
          </section>
          <div class="button-row">
            <button @click="cancelActivityEdit">取消</button>
            <button class="primary-button" @click="saveActivity">保存活动</button>
          </div>
        </div>
      </section>
    </div>

    <div v-if="cropDialog" class="modal-backdrop" @click.self="closeCenterCrop">
      <section
        class="dialog panel"
        role="dialog"
        aria-modal="true"
        aria-label="居中裁剪"
        tabindex="-1"
        @keydown.esc="closeCenterCrop"
        @keydown="trapDialogFocus"
      >
        <div class="dialog-head">
          <h2>居中裁剪</h2>
          <button aria-label="关闭裁剪" @click="closeCenterCrop">×</button>
        </div>
        <p>按所选比例从图片中心裁切。保存会创建新的 IndexedDB 图片 Blob，不覆盖原图。</p>
        <label>裁剪比例
          <select v-model="cropRatio">
            <option value="1:1">1:1 正方形</option>
            <option value="16:9">16:9 横图</option>
            <option value="9:16">9:16 竖图</option>
            <option value="3:4">3:4 卡面</option>
            <option value="free">自由比例（保留原尺寸）</option>
          </select>
        </label>
        <div v-if="cropPreviewUrl" class="center-crop-preview">
          <img :src="cropPreviewUrl" alt="居中裁剪预览" />
        </div>
        <p role="status">{{ cropStatus }}</p>
        <div class="button-row">
          <button :disabled="cropBusy" @click="previewCenterCrop">生成裁剪预览</button>
          <button :disabled="cropBusy" @click="closeCenterCrop">取消</button>
          <button
            class="primary-button"
            :disabled="cropBusy || !cropPreviewBlob"
            @click="saveCenterCrop"
          >保存为新图片</button>
        </div>
      </section>
    </div>

    <div v-if="tagsDialog" class="modal-backdrop" @click.self="tagsDialog = false">
      <section class="dialog panel" role="dialog" aria-modal="true" aria-label="标签管理" tabindex="-1"
        @keydown.esc="tagsDialog = false" @keydown="trapDialogFocus">
        <div class="dialog-head"><h2>{{ activeGame?.name }} · 标签管理</h2><button @click="tagsDialog = false">×</button></div>
        <div class="form-row">
          <input v-model="newTag" placeholder="添加全局来源 / 活动标签" @keydown.enter.prevent="addGameTag" />
          <button @click="addGameTag">添加标签</button>
        </div>
        <div class="tag-list">
          <span v-for="tag in root.tags[activeGameId] || []" :key="tag" class="tag">
            #{{ tag }} <button :aria-label="`删除${tag}`" @click="removeGameTag(tag)">×</button>
          </span>
        </div>
      </section>
    </div>

    <div v-if="statsDialog" class="modal-backdrop" @click.self="statsDialog = false">
      <section class="dialog panel" role="dialog" aria-modal="true" aria-label="统计分析" tabindex="-1"
        @keydown.esc="statsDialog = false" @keydown="trapDialogFocus">
        <div class="dialog-head"><h2>{{ activeGame?.name }} · 统计分析</h2><button @click="statsDialog = false">×</button></div>
        <div class="stats-grid">
          <div><strong>{{ stats.pulls }}</strong><span>累计抽数</span></div>
          <div><strong>{{ stats.owned }}/{{ stats.items }}</strong><span>收藏进度</span></div>
          <div><strong>{{ stats.budget }}</strong><span>预算</span></div>
          <div><strong>{{ stats.actualSpend }}</strong><span>实际货币消耗</span></div>
          <div><strong>{{ stats.recharge }}</strong><span>充值金额</span></div>
          <div><strong>{{ stats.pity }}</strong><span>最高保底进度</span></div>
          <div><strong>{{ stats.offBanner }}</strong><span>歪卡</span></div>
          <div><strong>{{ stats.duplicates }}</strong><span>重复卡 / 部件</span></div>
          <div><strong>{{ stats.wishlist }}</strong><span>愿望单数量</span></div>
          <div><strong>{{ stats.recentAcquisitions }}</strong><span>本月获取</span></div>
        </div>
        <h3>稀有度分布</h3>
        <div class="tag-list">
          <span v-for="(count, rarity) in stats.rarities" :key="rarity" class="tag">
            {{ rarity }} · {{ count }}
          </span>
          <span v-if="!Object.keys(stats.rarities).length" class="status">暂无稀有度记录</span>
        </div>
        <h3>标签记录</h3>
        <div class="tag-list">
          <span v-for="tag in root.tags[activeGameId] || []" :key="tag" class="tag">#{{ tag }}</span>
        </div>
      </section>
    </div>

    <div v-if="syncDialog" class="modal-backdrop" @click.self="syncDialog = false">
      <section class="dialog panel wide" role="dialog" aria-modal="true" aria-label="私有仓库同步" tabindex="-1"
        @keydown.esc="syncDialog = false" @keydown="trapDialogFocus">
        <div class="dialog-head">
          <h2>手动同步 · 新私有数据仓库</h2>
          <button aria-label="关闭" @click="syncDialog = false">×</button>
        </div>
        <p class="warning-text">
          不会自动同步或默认写入旧仓库。Token 仅保留在当前页面内存，不写入本机持久存储。
          拉取会先预览并建立恢复点；SHA 不匹配时拦截自动覆盖。
        </p>
        <div class="form-row">
          <label>新私有仓库（owner/repo）
            <input v-model="syncRepo" autocomplete="off" placeholder="owner/private-data-repo" />
          </label>
          <label>GitHub Token（仅本次页面会话）
            <input v-model="syncToken" type="password" autocomplete="new-password" />
          </label>
        </div>
        <div class="button-row">
          <button :disabled="syncBusy" @click="previewRemote()">拉取并预览</button>
          <button :disabled="syncBusy" @click="loadSyncHistory">查看历史版本</button>
          <button :disabled="syncBusy" @click="pushLocalData">检查 SHA 后推送</button>
        </div>
        <pre v-if="syncPreview" class="diff">{{ syncPreview.diff }}</pre>
        <p v-if="syncConflict" class="warning-text" role="alert">{{ syncConflict }}</p>
        <label v-if="syncConflict" class="inline-label">
          <input v-model="syncConflictOverride" type="checkbox" />
          我已核对数据差异，并确认在创建恢复点后以该预览版本替换本机数据
        </label>
        <button
          v-if="syncPreview"
          class="primary-button"
          :disabled="syncBusy || (!!syncConflict && !syncConflictOverride)"
          @click="applyRemotePreview"
        >建立恢复点并应用预览数据（只读云端）</button>
        <p v-if="syncStatus" class="status-text" role="status">{{ syncStatus }}</p>
        <section v-if="syncHistory.length" class="history-list">
          <h3>数据文件历史版本</h3>
          <article v-for="entry in syncHistory" :key="entry.sha" class="history-row">
            <div><strong>{{ entry.date || '日期未知' }}</strong><p>{{ entry.message }}</p><code>{{ entry.sha }}</code></div>
            <button :disabled="syncBusy" @click="previewRemote(entry.sha)">预览此版本</button>
          </article>
        </section>
      </section>
    </div>

    <div v-if="restoreDialog" class="modal-backdrop" @click.self="restoreDialog = false">
      <section class="dialog panel wide" role="dialog" aria-modal="true" aria-label="本机恢复点" tabindex="-1"
        @keydown.esc="restoreDialog = false" @keydown="trapDialogFocus">
        <div class="dialog-head"><h2>本机恢复点</h2><button @click="restoreDialog = false">×</button></div>
        <p v-if="!localSnapshots.length">尚无恢复点。旧版迁移和云端应用会在变更前自动建立恢复点。</p>
        <article v-for="snapshot in localSnapshots" :key="snapshot.id" class="history-row">
          <div><strong>{{ snapshot.reason }}</strong><p>{{ snapshot.createdAt }}</p></div>
          <button @click="restoreLocalSnapshot(snapshot)">恢复此版本</button>
        </article>
      </section>
    </div>

    <div v-if="imagePreview" class="image-preview" @click.self="imagePreview = null"
      @keydown.esc="imagePreview = null" tabindex="-1">
      <button aria-label="关闭图片预览" @click="imagePreview = null">×</button>
      <img :src="imagePreview.url" :alt="imagePreview.title" />
      <strong>{{ imagePreview.title }}</strong>
    </div>
  </div>
</template>
