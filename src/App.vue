<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import { dbGet, dbSet } from './db';
import { inspectLegacyData } from './legacy';
  
const defaultGames = [
  { id: 'inikki', name: '无限暖暖', type: 'suit', cover: '' },
  { id: 'snikki', name: '闪耀暖暖', type: 'suit', cover: '' },
  { id: 'wd', name: '未定事件簿', type: 'card', cover: '' },
  { id: 'sjzw', name: '世界之外', type: 'card', cover: '' },
  { id: 'ymzx', name: '夜幕之下', type: 'card', cover: '' }
];

const defaultTags = {
  inikki: ['限定抽卡', '复刻', '主线'],
  snikki: ['限定抽卡', '复刻', '主线'],
  wd: ['限定卡池', '生日活动', '主线'],
  sjzw: ['限定卡池', '复刻', '主线'],
  ymzx: ['限定卡池', '复刻', '主线']
};

const root = reactive({
  games: structuredClone(defaultGames),
  tags: structuredClone(defaultTags),
  schemaVersion: 2,
  updatedAt: '',
  assetPaths: {},
  syncBase: null,
  syncSha: null
});

const activities = reactive({});
const ready = ref(false);
const error = ref('');
const legacyCheck = ref('');
const activeGameId = ref('');
const layout = ref('vertical');
const search = ref('');
const activityFilter = ref('all');
const expandedId = ref('');
const editing = ref(false);
const form = ref({});

const activeGame = computed(() =>
  root.games.find(game => game.id === activeGameId.value)
);

const currentActivities = computed(() =>
  [...(activities[activeGameId.value] || [])].sort((a, b) =>
    (b.startDate || '').localeCompare(a.startDate || '')
  )
);

function localToday() {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function statusOf(activity) {
  if (activity.skipped) return { key: 'skipped', text: '已跳过' };
  if (activity.permanent) return { key: 'permanent', text: '常驻' };

  const today = localToday();
  if (!activity.startDate || !activity.endDate) {
    return { key: 'unknown', text: '待补时间' };
  }
  if (today < activity.startDate) {
    return { key: 'upcoming', text: '未开始' };
  }
  if (today > activity.endDate) {
    return { key: 'ended', text: '已结束' };
  }

  const remaining = Math.round(
    (new Date(`${activity.endDate}T12:00:00`) -
      new Date(`${today}T12:00:00`)) / 86400000
  );

  return remaining <= 3
    ? {
        key: 'ending',
        text: remaining === 0 ? '今日结束' : `即将结束 · 剩 ${remaining} 天`
      }
    : { key: 'active', text: `进行中 · 剩 ${remaining} 天` };
}

function activityStats(activity) {
  let owned = 0;
  let total = 0;
  let pulls = 0;

  for (const module of activity.modules || []) {
    if (module.moduleCategory !== 'collection') continue;
    pulls += Number(module.pulls) || 0;
    for (const item of module.items || []) {
      total++;
      if (item.owned) owned++;
    }
  }

  return { owned, total, pulls };
}

const filteredActivities = computed(() =>
  currentActivities.value.filter(activity => {
    const text = [
      activity.title,
      activity.note,
      ...(activity.modules || []).flatMap(module => [
        module.suitName,
        module.title,
        ...(module.items || []).map(item => item.name)
      ])
    ].join(' ').toLowerCase();

    return text.includes(search.value.trim().toLowerCase()) &&
      (activityFilter.value === 'all' ||
        statusOf(activity).key === activityFilter.value);
  })
);

async function saveRoot() {
  root.updatedAt = new Date().toISOString();
  await dbSet('meta', 'root', structuredClone(root));
}

async function saveActivities() {
  root.updatedAt = new Date().toISOString();
  await dbSet(
    'activities',
    activeGameId.value,
    structuredClone(activities[activeGameId.value] || [])
  );
  await dbSet('meta', 'root', structuredClone(root));
}

function openNewActivity() {
  form.value = {
    id: '',
    title: '',
    startDate: localToday(),
    endDate: '',
    permanent: false,
    skipped: false,
    rerunCount: 0,
    budget: 0,
    bannerUrl: '',
    note: '',
    tags: [],
    modules: []
  };
  editing.value = true;
}

function openEditActivity(activity) {
  form.value = structuredClone(activity);
  editing.value = true;
}

function addModule(category) {
  form.value.modules ||= [];

  if (category === 'story') {
    form.value.modules.push({
      moduleId: crypto.randomUUID(),
      moduleCategory: 'story',
      title: '',
      storyNote: '',
      charImages: [],
      sceneImages: []
    });
  } else {
    form.value.modules.push({
      moduleId: crypto.randomUUID(),
      moduleCategory: 'collection',
      suitName: '',
      source: 'cardPool',
      pulls: 0,
      items: []
    });
  }
}

function addItem(module) {
  module.items ||= [];
  module.items.push({
    id: crypto.randomUUID(),
    name: '',
    owned: false,
    imgUrl: ''
  });
}

async function saveActivity() {
  if (!form.value.title?.trim()) {
    alert('请填写活动名称');
    return;
  }
  if (!form.value.permanent &&
      (!form.value.startDate ||
       !form.value.endDate ||
       form.value.endDate < form.value.startDate)) {
    alert('请检查开始和结束日期');
    return;
  }

  const list = activities[activeGameId.value] ||= [];
  const activity = structuredClone(form.value);
  activity.title = activity.title.trim();
  activity.updatedAt = new Date().toISOString();

  const index = list.findIndex(item => item.id === activity.id);
  if (index >= 0) {
    list[index] = activity;
  } else {
    activity.id = `act_${crypto.randomUUID()}`;
    list.unshift(activity);
  }

  try {
    await saveActivities();
    editing.value = false;
  } catch (e) {
    error.value = `保存失败：${e.message}`;
  }
}

async function toggleOwned(item) {
  item.owned = !item.owned;
  try {
    await saveActivities();
  } catch (e) {
    item.owned = !item.owned;
    error.value = `保存失败：${e.message}`;
  }
}

function imageUrl(value) {
  // 旧版外部图片地址可直接展示；新版本地图片 ID 稍后接入加载器。
  return typeof value === 'string' && !value.startsWith('img_')
    ? value
    : '';
}

async function checkLegacyFile(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;

  legacyCheck.value = '正在检查文件，请稍候…';

  try {
    const data = JSON.parse(await file.text());
    const result = inspectLegacyData(data);

    legacyCheck.value =
      `检查完成：${result.gameCount} 个游戏、` +
      `${result.activityCount} 个活动、` +
      `${result.embeddedImages} 张内嵌图片、` +
      `${result.externalImages} 张外链图片。` +
      '尚未导入或修改任何数据。';
  } catch (e) {
    legacyCheck.value = `检查失败：${e.message}`;
  }
}
onMounted(async () => {
  try {
    const savedRoot = await dbGet('meta', 'root');
    if (savedRoot) Object.assign(root, savedRoot);

    for (const game of root.games) {
      activities[game.id] =
        (await dbGet('activities', game.id)) || [];
    }

    ready.value = true;
  } catch (e) {
    error.value = `读取本机数据失败：${e.message}`;
  }
});
</script>

<template>
  <div class="app">
      <div
      v-if="activeGame && imageUrl(currentActivities[0]?.bannerUrl || activeGame.cover)"
      class="activity-wallpaper"
      :style="{
        backgroundImage:
          `url('${imageUrl(currentActivities[0]?.bannerUrl || activeGame.cover)}')`
      }"
      aria-hidden="true"
    ></div>
    <header class="topbar">
      <div class="topbar-actions">
        <button
          v-if="activeGame"
          aria-label="返回游戏选择"
          @click="activeGameId = ''"
        >← 返回</button>
        <h1>{{ activeGame ? activeGame.name : '游戏活动手帐' }}</h1>
      </div>
      <button
        v-if="activeGame"
        class="primary-button"
        @click="openNewActivity"
      >＋新增活动</button>
    </header>

    <main class="main">
      <p v-if="error" class="panel" role="alert">{{ error }}</p>
      <p v-if="!ready" class="panel">正在读取本机数据…</p>

      <template v-else-if="!activeGame">
        <section class="panel hero">
          <h2>选择游戏</h2>
          <p>这里是新版页面的基础结构；旧版数据尚未迁移。</p>
          <label>
  选择旧版 JSON，检查迁移规模：
  <input
    type="file"
    accept=".json,application/json"
    @change="checkLegacyFile"
  />
</label>
<p role="status">{{ legacyCheck }}</p>
        </section>

        <div class="game-grid">
          <article
            v-for="game in root.games"
            :key="game.id"
            class="game-card"
          >
            <button
              style="width: 100%; text-align: left; padding: 0;"
              :aria-label="`打开${game.name}`"
              @click="activeGameId = game.id"
            >
              <img
                v-if="imageUrl(game.cover)"
                :src="imageUrl(game.cover)"
                :alt="`${game.name}封面`"
              />
              <div v-else
                style="height: 180px; display: grid; place-items: center; background: #f2e4ed;"
              >✦</div>
              <div class="game-card-body">
                <strong>{{ game.name }}</strong>
                <p>{{ (activities[game.id] || []).length }} 个活动</p>
              </div>
            </button>
          </article>
        </div>
      </template>

      <template v-else>
        <section class="summary panel">
          <div>
            <h2>{{ activeGame.name }} · 活动时间轴</h2>
            <p>按大活动开始日期倒序排列</p>
          </div>
          <div class="summary-numbers">
            <div>
              <strong>{{ currentActivities.length }}</strong>
              <span>活动总数</span>
            </div>
            <div>
              <strong>
                {{ currentActivities.filter(a =>
                  ['active', 'ending'].includes(statusOf(a).key)
                ).length }}
              </strong>
              <span>进行中</span>
            </div>
          </div>
        </section>

        <section class="toolbar panel">
          <button @click="layout = layout === 'vertical'
            ? 'horizontal' : 'vertical'">
            {{ layout === 'vertical' ? '切换横向卷轴' : '切换竖向鱼骨' }}
          </button>

          <input
            v-model="search"
            aria-label="搜索活动"
            placeholder="搜索活动、套装或卡面"
          />

          <select v-model="activityFilter" aria-label="筛选活动状态">
            <option value="all">全部状态</option>
            <option value="upcoming">未开始</option>
            <option value="active">进行中</option>
            <option value="ending">即将结束</option>
            <option value="ended">已结束</option>
            <option value="permanent">常驻</option>
            <option value="skipped">已跳过</option>
          </select>
        </section>

        <p v-if="!filteredActivities.length" class="panel">
          暂无符合条件的活动记录。
        </p>

        <div
          v-else
          class="timeline"
          :class="layout"
        >
          <article
            v-for="(activity, index) in filteredActivities"
            :key="activity.id"
            class="activity-wrap"
            :class="{ right: index % 2 === 1 }"
          >
            <div class="activity-card panel">
              <button
                class="activity-cover"
                :aria-expanded="expandedId === activity.id"
                @click="expandedId = expandedId === activity.id
                  ? '' : activity.id"
              >
                <img
                  v-if="imageUrl(activity.bannerUrl)"
                  :src="imageUrl(activity.bannerUrl)"
                  :alt="`${activity.title}活动图`"
                />
                <span class="cover-content">
                  <small>
                    {{ activity.startDate || '常驻' }}
                    —
                    {{ activity.endDate || '不限' }}
                  </small>
                  <strong>{{ activity.title }}</strong>
                </span>
              </button>

              <div class="activity-body">
                <div class="badges">
                  <span
                    class="status"
                    :class="statusOf(activity).key"
                  >{{ statusOf(activity).text }}</span>
                  <span
                    v-if="activity.rerunCount"
                    class="status rerun"
                  >复刻 {{ activity.rerunCount }} 次</span>
                </div>

                <p>
                  获取 {{ activityStats(activity).owned }}
                  /{{ activityStats(activity).total }}
                  · {{ activityStats(activity).pulls }} 抽
                </p>

                <button @click="openEditActivity(activity)">
                  编辑
                </button>

                <div
                  v-if="expandedId === activity.id"
                  class="modules"
                >
                  <section
                    v-for="module in activity.modules || []"
                    :key="module.moduleId"
                    class="module"
                  >
                    <template v-if="module.moduleCategory === 'collection'">
                      <h3>{{ module.suitName || '收集模块' }}</h3>
                      <p>
                        {{ module.source === 'topUp'
                          ? '累充'
                          : module.source === 'free'
                            ? '免费'
                            : '卡池' }}
                        · {{ module.pulls || 0 }} 抽
                      </p>

                      <div class="item-grid">
                        <div
                          v-for="item in module.items || []"
                          :key="item.id"
                          class="collect-item"
                        >
                          <button
                            class="item-check"
                            :aria-label="`${item.owned
                              ? '取消获取'
                              : '标记获取'}${item.name || '收藏项'}`"
                            :aria-pressed="!!item.owned"
                            @click="toggleOwned(item)"
                          >
                            <img
                              v-if="imageUrl(item.imgUrl)"
                              :src="imageUrl(item.imgUrl)"
                              :alt="item.name || '收藏项图片'"
                            />
                            <span v-else>◇</span>
                            <span class="owned-mark">
                              {{ item.owned ? '✓' : '○' }}
                            </span>
                          </button>
                          <span>{{ item.name || '未命名' }}</span>
                        </div>
                      </div>
                    </template>

                    <template v-else>
                      <h3>{{ module.title || '剧情记录' }}</h3>
                      <p>{{ module.storyNote }}</p>
                    </template>
                  </section>
                </div>
              </div>
            </div>
          </article>
        </div>
      </template>
    </main>

    <div v-if="editing" class="modal-backdrop">
      <section
        class="dialog panel wide"
        role="dialog"
        aria-modal="true"
        aria-label="编辑活动"
      >
        <div class="dialog-head">
          <h2>{{ form.id ? '编辑活动' : '新增活动' }}</h2>
          <button aria-label="关闭" @click="editing = false">×</button>
        </div>

        <div class="form-grid">
          <label>活动标题
            <input v-model="form.title" />
          </label>

          <div class="form-row">
            <label>开始日期
              <input v-model="form.startDate" type="date" />
            </label>
            <label>结束日期
              <input
                v-model="form.endDate"
                type="date"
                :disabled="form.permanent"
              />
            </label>
          </div>

          <div class="form-row">
            <label class="inline-label">
              <input v-model="form.permanent" type="checkbox" />
              常驻
            </label>
            <label class="inline-label">
              <input v-model="form.skipped" type="checkbox" />
              已跳过
            </label>
          </div>

          <div class="form-row">
            <label>复刻次数
              <input v-model.number="form.rerunCount"
                type="number" min="0" />
            </label>
            <label>活动预算
              <input v-model.number="form.budget"
                type="number" min="0" />
            </label>
          </div>

          <label>备忘
            <textarea v-model="form.note" rows="3"></textarea>
          </label>

          <div class="button-row">
            <button @click="addModule('collection')">
              ＋收集模块
            </button>
            <button @click="addModule('story')">
              ＋剧情模块
            </button>
          </div>

          <section
            v-for="(module, moduleIndex) in form.modules || []"
            :key="module.moduleId"
            class="editor-module"
          >
            <div class="button-row">
              <strong>
                {{ module.moduleCategory === 'collection'
                  ? '收集模块'
                  : '剧情模块' }}
                {{ moduleIndex + 1 }}
              </strong>
              <button @click="form.modules.splice(moduleIndex, 1)">
                删除模块
              </button>
            </div>

            <template v-if="module.moduleCategory === 'collection'">
              <label>套装／卡池名称
                <input v-model="module.suitName" />
              </label>
              <label>来源
                <select v-model="module.source">
                  <option value="cardPool">卡池</option>
                  <option value="topUp">累充</option>
                  <option value="free">免费</option>
                </select>
              </label>
              <label>抽数
                <input v-model.number="module.pulls"
                  type="number" min="0" />
              </label>

              <button @click="addItem(module)">
                ＋添加收藏项
              </button>

              <div
                v-for="(item, itemIndex) in module.items || []"
                :key="item.id"
                class="item-editor"
              >
                <label>名称
                  <input v-model="item.name" />
                </label>
                <label class="inline-label">
                  <input v-model="item.owned" type="checkbox" />
                  已拥有
                </label>
                <button @click="module.items.splice(itemIndex, 1)">
                  删除
                </button>
              </div>
            </template>

            <template v-else>
              <label>剧情标题
                <input v-model="module.title" />
              </label>
              <label>剧情记录
                <textarea v-model="module.storyNote" rows="4"></textarea>
              </label>
            </template>
          </section>

          <div class="button-row">
            <button @click="editing = false">取消</button>
            <button class="primary-button" @click="saveActivity">
              保存活动
            </button>
          </div>
        </div>
      </section>
    </div>
  </div>
</template>
