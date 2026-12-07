// 米仓 4.0 · 应用主逻辑
import {
  initDB, getAll, get, put, putMany, remove, removeMany, clearStore, setMeta, getMeta,
  getBlob, putBlob, deleteBlobs, getAllAssets, storageEstimate,
} from './db.js';
import {
  APP_VERSION, FORMAT_VERSION, TYPES, STATUS, RIGHTS, SORTS, uid, now, today, newRecord,
  normalizeRecord, normalizeCategory, normalizeTag, normalizeAsset, normalizeTagList, resolveTextPayload,
  normalizeFieldDefinition, normalizeFieldDefinitions, migrateLegacyFieldDefinitions, mergeFieldDefinitions, FIELD_TYPES,
  formatSize, dateLabel, timeLabel, safeHttpUrl, extOf, cleanText,
} from './model.js';
import {
  exportBackup, exportRecords, exportJson, prepareImport, commitPreparedImport,
  checkIntegrity, repairIntegrity, lastBackupInfo, PART_SIZES,
} from './backup.js';
import { snapshotInfo, restoreSnapshot, dropSnapshot } from './safety.js';
import { DOC_SECTIONS, docAsMarkdown, allDocsMarkdown } from './docs.js';
import { sha256, buildZip, readZip } from './zip.js';
import {
  downloadBlob, saveBlob, canShareFiles, shareFiles, prepareShareFiles, sharePreparedFiles, shareSupport, shareText, saveBlobsToFolder,
} from './platform.js';
import {
  formatDuration, probeVideo, grabFrames, clipVideo, canClipVideo,
} from './media.js';
import { extractText, fileKind } from './importer.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const APP_URL = 'https://wmz996.github.io/shicang2.0-project-files/';
const REPO_URL = 'https://github.com/wmz996/shicang2.0-project-files';
const RELEASE_URL = `${REPO_URL}/releases/tag/v4.5.0`;
const PAGE_SIZE = 48;
const DEFAULT_SHORTCUTS = [
  { id: 'sc-all', label: '全部', icon: '▦', kind: 'filter', filter: {} },
  { id: 'sc-triage', label: '待整理', icon: '◇', kind: 'filter', filter: { status: 'triage' } },
  { id: 'sc-web', label: '网址', icon: '↗', kind: 'filter', filter: { type: 'web' } },
  { id: 'sc-recent', label: '最近添加', icon: '＋', kind: 'filter', filter: { sort: 'created' } },
];

// 六组筛选：两行三列，顺序和显示字段都能改。
const DEFAULT_FILTER_GROUPS = ['type', 'category', 'status', 'field', 'sort', 'tag'];
export const FILTER_DIMENSIONS = {
  type: { label: '类型' }, category: { label: '分类' }, status: { label: '状态' },
  sort: { label: '排序' }, tag: { label: '标签' },
  rating: { label: '评分' }, field: { label: '字段' },
};
// 编辑页可以被隐藏的块；自定义字段和保存按钮永远在，这是「留个口子」。
const EDITOR_BLOCKS = [
  ['title', '标题'], ['type', '媒体类型'], ['author', '作者 / 来源'], ['links', '来源网址'],
  ['files', '附件与视频选项'], ['text', '文本内容'], ['category', '分类与标签'],
  ['more', '更多信息（状态、评分等）'], ['custom', '自定义字段'], ['note', '备注'],
];

const state = {
  records: [], assets: [], categories: [], tags: [],
  view: 'library',
  type: 'all', category: '', status: '', rights: '', sort: 'updated', search: '', rating: 0,
  activeTags: new Set(), density: 'medium',
  selecting: false, selected: new Set(), filtered: [],
  page: 1,
  editing: null, pendingFiles: [], removedAssetIds: new Set(), pendingCoverIndex: null,
  shortcuts: [], activeShortcut: '',
  exportMode: 'full', exportParts: [],
  filterGroups: DEFAULT_FILTER_GROUPS.slice(),
  filterField: '',
  // 同一维度可以放多个筛选格（例如两个「自定义字段」）。第 1 个用上面的老字段，
  // 第 2 个起存在这里，键是 `${维度}#${序号}`，互相 AND。
  extraSlots: {},
  fieldNames: [], fieldDefinitions: { schemaVersion: 1, fields: [] },
  tagGroups: [],
  appearance: null,
  editorHidden: new Set(),
  collapsedCats: new Set(), collapsedTags: new Set(),
  chapters: [], chapterPick: new Set(), importingText: false,
  lastError: null,
};
let toastTimer = null;
let renderToken = 0;
let fieldTemplateImportMode = 'merge';
const thumbUrls = new Map();
const fullUrls = new Map();

/* ---------- 基础工具 ---------- */
function toast(message, ms = 2600, type = '') {
  const el = $('#toast');
  el.textContent = message;
  el.className = `toast show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}
const catOf = id => state.categories.find(c => c.id === id);
const tagOf = id => state.tags.find(t => t.id === id);
const assetOf = id => state.assets.find(a => a.id === id);
const isLive = r => !r.deletedAt;

function categoryPath(c) {
  if (!c) return '';
  const names = [];
  let node = c, guard = 0;
  while (node && guard++ < 64) {
    names.unshift(node.name);
    node = node.parentId ? catOf(node.parentId) : null;
  }
  return names.join(' / ');
}
function categoryDescendants(id, acc = []) {
  for (const child of state.categories.filter(c => c.parentId === id)) {
    if (acc.includes(child.id)) continue;
    acc.push(child.id);
    categoryDescendants(child.id, acc);
  }
  return acc;
}
function categoryMatches(record, id) {
  if (!id) return true;
  if (record.categoryId === id) return true;
  return categoryDescendants(id).includes(record.categoryId);
}
function shortUrl(url, max = 42) {
  try {
    const u = new URL(url);
    const rest = `${u.pathname === '/' ? '' : u.pathname}${u.search ? '?…' : ''}`;
    const text = `${u.hostname.replace(/^www\./, '')}${rest}`;
    return text.length > max ? `${text.slice(0, max - 1)}…` : text;
  } catch { return String(url || '').slice(0, max); }
}
function groupParts(group) {
  return String(group || '未分组').split(' / ').filter(Boolean);
}
function groupParent(group) {
  const parts = groupParts(group);
  return parts.length > 1 ? parts.slice(0, -1).join(' / ') : '';
}
function groupAncestors(group) {
  const parts = groupParts(group);
  const out = [];
  for (let i = 1; i <= parts.length; i++) out.push(parts.slice(0, i).join(' / '));
  return out;
}
function recordText(r) {
  const c = r.content || {};
  return [
    r.title, r.author, r.source, r.note, categoryPath(catOf(r.categoryId)),
    c.series, c.localPath, c.quantityNote, (c.subjects || []).join(' '),
    ...(r.links || []), ...(r.tagIds || []).map(id => tagOf(id)?.name || ''),
  ].join(' ').toLowerCase();
}

function capCache(map) {
  if (map.size <= 320) return;
  const keys = [...map.keys()].slice(0, map.size - 300);
  for (const key of keys) {
    URL.revokeObjectURL(map.get(key));
    map.delete(key);
  }
}
async function assetUrl(assetId, full = false) {
  if (!assetId) return '';
  const cache = full ? fullUrls : thumbUrls;
  if (cache.has(assetId)) return cache.get(assetId);
  const meta = assetOf(assetId);
  if (!meta) return '';
  let blob = null;
  if (!full && meta.mime.startsWith('video/')) blob = await getBlob(`poster:${assetId}`);
  if (!full && !blob && meta.hasThumb) blob = await getBlob(`thumb:${assetId}`);
  if (!blob) blob = await getBlob(assetId);
  if (!blob) return '';
  const url = URL.createObjectURL(blob);
  cache.set(assetId, url);
  capCache(cache);
  return url;
}
const thumbRetry = new Set();
async function backfillThumbs() {
  const need = state.assets.filter(a => !a.hasThumb && (a.mime.startsWith('image/') || a.mime.startsWith('video/')) && !thumbRetry.has(a.id));
  for (const asset of need.slice(0, 6)) {
    thumbRetry.add(asset.id);
    try {
      const blob = await getBlob(asset.id);
      if (!blob) continue;
      const { thumb, width, height } = await makeThumb(blob);
      if (!thumb) continue;
      await putBlob(`thumb:${asset.id}`, thumb);
      const meta = { ...asset, hasThumb: true, width: asset.width || width, height: asset.height || height };
      await put('assets', meta);
      const current = state.assets.find(a => a.id === asset.id);
      if (current) Object.assign(current, meta);
      thumbUrls.delete(asset.id); fullUrls.delete(asset.id);
    } catch (error) { console.warn('补封面失败', error); }
  }
  if (need.length) { hydrateCovers(); }
  if (need.length > 6) setTimeout(backfillThumbs, 800);
}

function hydrateCovers(root = document) {
  $$('[data-cover]', root).forEach(async img => {
    const url = await assetUrl(img.dataset.cover);
    if (!url) { img.remove(); return; }
    if (img.isConnected) img.src = url;
  });
  $$('[data-full-image]', root).forEach(async img => {
    const url = await assetUrl(img.dataset.fullImage, true);
    if (url && img.isConnected) img.src = url;
  });
}


function askConfirm(message, okText = '确定', tone = 'danger') {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'sheet compact-sheet confirm-sheet';
    dialog.innerHTML = `<div id="confirm-body">
      <h3>请确认</h3>
      <p class="confirm-text">${esc(message).replace(/\n/g, '<br>')}</p>
      <div class="compact-actions">
        <button class="ghost-btn" data-confirm="0">取消</button>
        <button class="${tone === 'danger' ? 'danger-btn' : 'primary-btn'}" data-confirm="1">${esc(okText)}</button>
      </div></div>`;
    document.body.appendChild(dialog);
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      resolve(value);
      if (dialog.open) dialog.close();
      setTimeout(() => dialog.remove(), 120);
    };
    dialog.addEventListener('click', event => {
      const btn = event.target.closest('[data-confirm]');
      if (btn) finish(btn.dataset.confirm === '1');
    });
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
    dialog.showModal();
  });
}

/* ---------- 主题与设置 ---------- */
function applySettings() {
  let settings = {};
  try { settings = JSON.parse(localStorage.getItem('shicang-settings') || '{}'); } catch { settings = {}; }
  state.density = settings.density || 'medium';
  state.sort = settings.sort || 'updated';
  state.theme = settings.theme || 'system';
  document.documentElement.dataset.theme = state.theme;
  const density = $('#density-setting'); if (density) density.value = state.density;
  const sortSetting = $('#sort-setting'); if (sortSetting) sortSetting.value = state.sort;
  const theme = $('#theme-setting'); if (theme) theme.value = state.theme;
  const sortSelect = $('#sort'); if (sortSelect) sortSelect.value = state.sort;
}
function saveSettings() {
  const settings = {
    density: $('#density-setting').value,
    sort: $('#sort-setting').value,
    theme: $('#theme-setting').value,
  };
  localStorage.setItem('shicang-settings', JSON.stringify(settings));
  state.density = settings.density;
  state.sort = settings.sort;
  state.theme = settings.theme;
  document.documentElement.dataset.theme = settings.theme;
  state.page = 1;
  renderLibrary();
}

/* ---------- 加载与渲染 ---------- */
async function refresh() {
  const [records, assets, categories, tags] = await Promise.all([
    getAll('records'), getAllAssets(), getAll('categories'), getAll('tags'),
  ]);
  state.records = records.map(normalizeRecord);
  state.assets = assets.map(normalizeAsset);
  state.categories = categories.map(normalizeCategory);
  state.tags = tags.map(normalizeTag);
  renderAll();
}

function renderAll() {
  fillCategorySelects();
  renderLibrary();
  renderManage();
  renderStats();
  renderShortcutList();
  renderFieldDefinitions();
  const trashCount = state.records.filter(r => r.deletedAt).length;
  $('#trash-summary').textContent = trashCount ? `回收站中有 ${trashCount} 条收藏。` : '删除的收藏会先进入回收站。';
  updateBackupHint();
}

function renderLibrary() {
  const query = state.search.trim().toLowerCase();
  let rows = state.records.filter(isLive).filter(r => {
    if (!matchesFilterSlots(r)) return false;
    if (state.activeTags.size && ![...state.activeTags].every(id => r.tagIds.includes(id))) return false;
    if (query && !recordText(r).includes(query)) return false;
    return true;
  });
  const sortKey = sortSlotValue();
  rows.sort((a, b) => {
    if (sortKey === 'title') return a.title.localeCompare(b.title, 'zh-Hans-CN');
    if (sortKey === 'created') return b.createdAt.localeCompare(a.createdAt);
    if (sortKey === 'rating') return (b.content.rating || 0) - (a.content.rating || 0);
    return b.updatedAt.localeCompare(a.updatedAt);
  });
  state.filtered = rows;

  const limited = rows.slice(0, state.page * PAGE_SIZE);
  const token = ++renderToken;
  const grid = $('#record-grid');
  grid.className = `record-grid ${state.density}`;
  grid.innerHTML = limited.map(cardHTML).join('');
  hydrateCovers(grid);
  setTimeout(backfillThumbs, 60);

  const total = state.records.filter(isLive).length;
  $('#library-summary').textContent = rows.length === total
    ? `${rows.length} 条收藏`
    : `${rows.length} 条结果 · 共 ${total} 条`;
  $('#empty-state').classList.toggle('hidden', rows.length > 0);
  if (!rows.length) {
    const filtered = Boolean(query || hasAnyFilterSlot() || state.activeTags.size);
    $('#empty-title').textContent = filtered ? '没有匹配的收藏' : '这里还空着';
    $('#empty-desc').textContent = filtered ? '换个关键词，或重置筛选试试。' : '添加图片组、视频、网址或文本资料。';
    $('#empty-add').textContent = filtered ? '重置筛选' : '添加第一条收藏';
  }
  $('#load-more').classList.toggle('hidden', limited.length >= rows.length);
  const catSlot = slotValue('category', 0);
  $('#active-filter-label').textContent = `${catSlot ? categoryPath(catOf(catSlot)) : '全部分类'} · ${SORTS.find(s => s[0] === sortSlotValue())?.[1] || '最近修改'}`;

  $$('#type-tabs button').forEach(b => {
    b.classList.toggle('selected', b.dataset.type === state.type);
    b.setAttribute('aria-selected', b.dataset.type === state.type ? 'true' : 'false');
  });
  $$('#density button').forEach(b => b.classList.toggle('selected', b.dataset.density === state.density));

  renderFilterGroups();
  const activeFilterCount = allActiveSlots().length + state.activeTags.size;
  const countDot = $('#filter-count');
  countDot.hidden = activeFilterCount === 0;
  countDot.textContent = activeFilterCount;

  $('#selected-count').textContent = `已选 ${state.selected.size} 条`;
  $('#bulk-bar').classList.toggle('hidden', !state.selecting);
  $('#select-mode').textContent = state.selecting ? '完成' : '选择';
  $('#select-mode').classList.toggle('active', state.selecting);

  // 标签跟着当前范围走：先给「当前分类/筛选结果」里用得最多的标签，再补全库标签
  const scope = state.records.filter(isLive).filter(r => categoryMatches(r, catSlot));
  const countIn = list => tag => list.filter(r => r.tagIds.includes(tag)).length;
  const countScoped = countIn(scope);
  const countAll = countIn(state.records.filter(isLive));
  const tagList = state.tags.slice().sort((a, b) => {
    const diff = countScoped(b.id) - countScoped(a.id) || countAll(b.id) - countAll(a.id);
    return diff || a.name.localeCompare(b.name, 'zh-Hans-CN');
  }).filter(t => countAll(t.id) > 0 || state.activeTags.has(t.id)).slice(0, 16);
  $('#tag-chips').innerHTML = tagList.map(t => `<button class="tag-chip ${state.activeTags.has(t.id) ? 'on' : ''}" data-filter-tag="${esc(t.id)}">${esc(t.name)}</button>`).join('');
  renderQuickBar();
}

function cardHTML(r) {
  const cover = assetOf(r.coverAssetId) || assetOf(r.assetIds[0]);
  const c = r.content || {};
  const status = STATUS.find(x => x[0] === c.status)?.[1] || '仅记录';
  const mediaAssets = r.assetIds.map(assetOf).filter(Boolean);
  const imageFiles = mediaAssets.filter(a => a.mime.startsWith('image/')).length;
  const videoFiles = mediaAssets.filter(a => a.mime.startsWith('video/')).length;
  const videoBytes = mediaAssets.filter(a => a.mime.startsWith('video/')).reduce((sum, a) => sum + (a.size || 0), 0);
  const videoDuration = mediaAssets.filter(a => a.mime.startsWith('video/')).reduce((sum, a) => sum + (a.duration || 0), 0);
  const media = r.type === 'image' ? `${c.imageCount ?? imageFiles} 张图片`
    : r.type === 'video' ? (videoFiles ? `${c.videoCount ?? videoFiles} 个视频${videoBytes ? ` · ${formatSize(videoBytes)}` : ''}${videoDuration ? ` · ${formatDuration(videoDuration)}` : ''}` : imageFiles ? `${imageFiles} 张截图${videoBytes ? '' : ''}` : '视频')
      : r.type === 'text' ? `${c.chapters?.length ? `${c.chapters.length} 章 · ` : ''}文本资料` : '网址';
  const checked = state.selected.has(r.id);
  const coverHtml = cover
    ? `<div class="record-cover"><img data-cover="${esc(cover.id)}" alt="" loading="lazy"><span class="type-badge">${TYPES[r.type].short}</span>${c.status !== 'record' ? `<span class="status-badge ${esc(c.status)}">${esc(status)}</span>` : ''}</div>`
    : `<div class="record-cover"><div class="placeholder ${r.type === 'video' ? 'video-placeholder' : r.type === 'text' ? 'text-placeholder' : ''}">${TYPES[r.type].icon}<small>${r.type === 'video' ? '视频封面未设置' : r.type === 'web' ? '网页收藏' : r.type === 'text' ? '文本资料' : '暂无封面'}</small></div><span class="type-badge">${TYPES[r.type].short}</span>${c.status !== 'record' ? `<span class="status-badge ${esc(c.status)}">${esc(status)}</span>` : ''}</div>`;
  return `<article class="record-card ${state.selecting && checked ? 'checked' : ''}" data-record="${esc(r.id)}" tabindex="0">
    ${coverHtml}
    ${state.selecting ? `<span class="select-check">${checked ? '✓' : ''}</span>` : ''}
    <div class="record-body">
      <h3>${esc(r.title)}</h3>
      <p>${esc(r.author || r.source || '未填写来源')} · ${esc(media)}</p>
      <div class="record-meta">${r.categoryId ? `<span>${esc(categoryPath(catOf(r.categoryId)))}</span>` : ''}${c.rating ? `<span>${'★'.repeat(c.rating)}</span>` : ''}</div>
    </div>
  </article>`;
}

function fillCategorySelects() {
  const sorted = state.categories.slice().sort((a, b) => categoryPath(a).localeCompare(categoryPath(b), 'zh-Hans-CN'));
  const options = sorted.map(c => `<option value="${esc(c.id)}">${esc(categoryPath(c))}</option>`).join('');
  const editor = $('#category');
  if (editor) editor.innerHTML = `<option value="">未分类</option>${options}`;
  renderFilterGroups();
  const shortcut = $('#shortcut-category');
  if (shortcut) shortcut.innerHTML = `<option value="">不限</option>${options}`;
  const tagShortcut = $('#shortcut-tag');
  if (tagShortcut) tagShortcut.innerHTML = `<option value="">不限</option>${state.tags.slice().sort((a, b) => a.name.localeCompare(b.name)).map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}`;
}

const COLLAPSE_KEY = 'micang-collapse-v1';
function loadCollapse() {
  state.collapsedCats = new Set();
  state.collapsedTags = new Set();
  try {
    const saved = JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}');
    if (Array.isArray(saved.cats)) state.collapsedCats = new Set(saved.cats);
    if (Array.isArray(saved.tags)) state.collapsedTags = new Set(saved.tags);
  } catch { /* 忽略损坏的本地偏好 */ }
}
function saveCollapse() {
  localStorage.setItem(COLLAPSE_KEY, JSON.stringify({
    cats: [...state.collapsedCats], tags: [...state.collapsedTags],
  }));
}

function renderManage() {
  const countAll = id => state.records.filter(r => isLive(r) && categoryMatches(r, id)).length;
  const countOwn = id => state.records.filter(r => isLive(r) && r.categoryId === id).length;
  const rows = [];
  const walk = (parentId, depth) => {
    const list = state.categories.filter(c => (c.parentId || null) === (parentId || null))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    for (const c of list) {
      const children = state.categories.filter(x => x.parentId === c.id);
      const collapsed = state.collapsedCats.has(c.id);
      rows.push(`<div class="category-row ${collapsed ? 'collapsed' : ''}" style="--depth:${depth}" data-cat-row="${esc(c.id)}">
        <button class="tree-toggle" data-toggle-category="${esc(c.id)}" ${children.length ? '' : 'disabled'} aria-label="${collapsed ? '展开' : '收起'}">${children.length ? (collapsed ? '▸' : '▾') : '·'}</button>
        <div class="tree-label"><b>${esc(c.name)}</b><small>${countAll(c.id)} 条${countOwn(c.id) !== countAll(c.id) ? `（本级 ${countOwn(c.id)}）` : ''}${children.length ? ` · ${children.length} 个子级` : ''}</small></div>
        <span class="row-actions">
          <button data-add-child="${esc(c.id)}">＋子级</button>
          <button data-quick-category="${esc(c.id)}">快捷</button>
          <button data-edit-category="${esc(c.id)}">编辑</button>
          <button data-delete-category="${esc(c.id)}">删除</button>
        </span></div>`);
      if (!collapsed) walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  $('#category-list').innerHTML = rows.length ? rows.join('') : '<p class="hint">还没有分类。可以先添加一个大分类。</p>';

  // 标签分组：按「A / B / C」的多层路径渲染，每一层都能折叠
  const used = group => state.tags.filter(t => groupAncestors(t.group || '未分组').includes(group));
  const groupSet = new Set(state.tagGroups);
  for (const tag of state.tags) for (const path of groupAncestors(tag.group || '未分组')) groupSet.add(path);
  const groups = [...groupSet].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  const visibleGroups = groups.filter(path => !groupAncestors(path).slice(0, -1).some(parent => state.collapsedTags.has(parent)));
  const tagRows = visibleGroups.map(path => {
    const depth = groupParts(path).length - 1;
    const name = groupParts(path).slice(-1)[0];
    const tags = used(path);
    const own = tags.filter(t => (t.group || '未分组') === path);
    const hasChildren = groups.some(g => groupParent(g) === path);
    const collapsed = state.collapsedTags.has(path);
    return `<div class="tag-group-head ${collapsed ? 'collapsed' : ''}" style="--depth:${depth}">
        <button class="tree-toggle" data-toggle-tag-group="${esc(path)}" ${hasChildren || own.length ? '' : 'disabled'}>${collapsed ? '▸' : '▾'}</button>
        <b>${esc(name)}</b><small>${tags.length} 个标签</small>
        <span class="row-actions">
          <button data-add-tag-to-group="${esc(path)}">＋标签</button>
          <button data-add-tag-subgroup="${esc(path)}">＋子组</button>
          <button data-rename-tag-group="${esc(path)}">改名</button>
          <button data-delete-tag-group="${esc(path)}">删除</button>
        </span>
      </div>
      ${collapsed ? '' : own.sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN')).map(t => `<div class="tag-row" style="--depth:${depth + 1}"><b>${esc(t.name)}</b><small>${state.records.filter(r => isLive(r) && r.tagIds.includes(t.id)).length} 条</small><span><button data-edit-tag="${esc(t.id)}">编辑</button><button data-delete-tag="${esc(t.id)}">删除</button></span></div>`).join('')}`;
  }).join('');
  $('#tag-list').innerHTML = tagRows || '<p class="hint">还没有标签。</p>';
  renderTagGroupOptions();
}

function renderStats() {
  const rows = state.records.filter(isLive);
  const liveAssets = state.assets.filter(a => rows.some(r => r.assetIds.includes(a.id)));
  const bytes = liveAssets.reduce((s, a) => s + (a.size || 0), 0);
  const cards = [
    ['收藏记录', rows.length],
    ['图片附件', liveAssets.filter(a => a.mime.startsWith('image/')).length],
    ['视频附件', liveAssets.filter(a => a.mime.startsWith('video/')).length],
    ['文本记录', rows.filter(r => r.type === 'text').length],
    ['附件总大小', formatSize(bytes)],
    ['浏览器占用', '…'],
  ];
  $('#stats').innerHTML = cards.map(([label, value]) => `<div class="stat-card"><small>${label}</small><b>${value}</b></div>`).join('');
  storageEstimate().then(estimate => {
    if (!estimate) return;
    const card = [...$('#stats').children].find(x => x.querySelector('small')?.textContent === '浏览器占用');
    if (!card) return;
    const used = formatSize(estimate.usage || 0);
    card.querySelector('b').textContent = estimate.quota ? `${used} / ${formatSize(estimate.quota)}` : used;
    const ratio = estimate.quota ? (estimate.usage || 0) / estimate.quota : 0;
    const badge = $('#storage-badge');
    badge.textContent = estimate.quota ? (ratio >= 0.85 ? `空间紧张 · ${used}` : `本地 · ${used}`) : '本地';
    badge.classList.toggle('storage-warning', ratio >= 0.85);
    badge.title = estimate.quota
      ? `浏览器配额估算：${formatSize(estimate.quota)}；已用 ${used}（${Math.round(ratio * 100)}%）。配额由浏览器和设备决定，不是米仓固定容量。`
      : '浏览器未提供存储配额估算';
  }).catch(() => {});
}

function updateBackupHint() {
  lastBackupInfo().then(info => {
    const hint = $('#backup-hint');
    if (!hint) return;
    hint.textContent = info.at
      ? `上次备份：${timeLabel(info.at)}${info.parts > 1 ? ` · ${info.parts} 卷` : ''}`
      : '还没有备份记录。建议先做一次完整备份。';
  }).catch(() => {});
}

/* ---------- 快捷入口 ---------- */
async function loadShortcuts() {
  const saved = await getMeta('shortcuts', null);
  state.shortcuts = Array.isArray(saved) && saved.length ? saved : structuredClone(DEFAULT_SHORTCUTS);
  if (!Array.isArray(saved)) await setMeta('shortcuts', state.shortcuts);
}
function shortcutSummary(s) {
  if (s.kind === 'view') return `页面：${({ library: '资料库', manage: '分类标签', data: '数据中心', settings: '设置' })[s.view] || '资料库'}`;
  if (s.kind === 'search') return `搜索：${s.search || '—'}`;
  if (s.kind === 'url') return s.url || '网址';
  const f = s.filter || {};
  const parts = [];
  if (f.type) parts.push(TYPES[f.type]?.short || f.type);
  if (f.field) parts.push(fieldValueLabel(f.field));
  for (const slot of f.slots || []) if (slot.dim === 'field' && slot.value) parts.push(fieldValueLabel(slot.value));
  if (f.status) parts.push(STATUS.find(x => x[0] === f.status)?.[1] || f.status);
  if (f.categoryId) parts.push(categoryPath(catOf(f.categoryId)) || '分类');
  if (f.tagId) parts.push(tagOf(f.tagId)?.name || '标签');
  if (f.sort) parts.push(SORTS.find(x => x[0] === f.sort)?.[1] || f.sort);
  return parts.length ? parts.join(' · ') : '全部';
}
function renderQuickBar() {
  const bar = $('#quick-bar');
  bar.innerHTML = state.shortcuts.map(s => `<button class="quick-chip ${state.activeShortcut === s.id ? 'on' : ''}" data-shortcut="${esc(s.id)}">${s.icon ? `<span class="q-icon">${esc(s.icon)}</span>` : ''}${esc(s.label)}</button>`).join('')
    + `<button class="quick-chip" data-shortcut-add>＋ 自定义</button>`;
}
function applyShortcut(s) {
  if (!s) return;
  state.activeShortcut = s.id;
  if (s.kind === 'view') {
    switchView(s.view || 'library');
    renderQuickBar();
    return;
  }
  if (s.kind === 'url') {
    const url = safeHttpUrl(s.url);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
    else toast('这个入口的网址无效', 3000, 'error');
    return;
  }
  // 其他入口都回到资料库并重置筛选
  state.type = 'all'; state.category = ''; state.status = ''; state.rights = '';
  state.rating = 0; state.filterField = ''; state.extraSlots = {};
  state.activeTags = new Set(); state.search = ''; state.sort = 'updated'; state.page = 1;
  $('#search').value = '';
  $('#clear-search').hidden = true;
  if (s.kind === 'search') {
    state.search = s.search || '';
    $('#search').value = state.search;
    $('#clear-search').hidden = !state.search;
  } else {
    const f = s.filter || {};
    if (f.type) state.type = f.type;
    if (f.status) state.status = f.status;
    if (f.rights) state.rights = f.rights;
    if (f.rating) state.rating = Number(f.rating) || 0;
    if (f.field) state.filterField = f.field;
    if (f.categoryId && catOf(f.categoryId)) state.category = f.categoryId;
    if (f.tagId && tagOf(f.tagId)) state.activeTags = new Set([f.tagId]);
    if (f.sort) state.sort = f.sort;
    if (Array.isArray(f.slots)) {
      for (const slot of f.slots) {
        const index = state.filterGroups.filter(dim => dim === slot.dim).length;
        setSlotValue(slot.dim, index, slot.value);
      }
    }
  }
  syncFilterInputs();
  switchView('library');
  renderLibrary();
}
function syncFilterInputs() {
  renderFilterGroups();
}

const BUILTIN_FILTER_FIELDS = ['标题', '媒体类型', '作者 / 创作者', '来源平台', '分类', '标签', '系列 / 作品', '状态', '发现日期'];
function allFieldNames() {
  const definitions = state.fieldDefinitions?.fields || [];
  const names = new Set();
  for (const field of definitions) {
    if (field.archived || !field.filterable) continue;
    names.add(field.name);
    for (const alias of field.legacyNames || []) names.add(alias);
  }
  for (const name of state.fieldNames || []) {
    const definition = fieldDefinitionForName(name);
    if (!definition || (!definition.archived && definition.filterable)) names.add(name);
  }
  for (const record of state.records.filter(isLive)) {
    for (const field of record.fields || []) {
      const definition = field.fieldId ? fieldDefinitionForId(field.fieldId) : fieldDefinitionForName(field.name);
      if (definition) {
        if (!definition.archived && definition.filterable) names.add(definition.name);
      } else if (field.name) names.add(field.name);
    }
  }
  if (!definitions.length) for (const name of BUILTIN_FILTER_FIELDS) names.add(name);
  return [...names].filter(Boolean);
}
function valuesForRecordField(record, name) {
  const definition = fieldDefinitionForName(name);
  const key = definition?.storageKey;
  const c = record.content || {};
  if (key === 'title' || name === '标题') return [record.title];
  if (key === 'type' || name === '媒体类型') return [TYPES[record.type]?.short || record.type];
  if (key === 'author' || name === '作者 / 创作者') return [record.author];
  if (key === 'source' || name === '来源平台') return [record.source];
  if (key === 'categoryId' || name === '分类') return [categoryPath(catOf(record.categoryId))];
  if (key === 'tagIds' || name === '标签') return (record.tagIds || []).map(id => tagOf(id)?.name || '');
  if (key === 'content.series' || name === '系列 / 作品') return [c.series];
  if (key === 'content.status' || name === '状态') return [STATUS.find(item => item[0] === c.status)?.[1] || ''];
  if (key === 'content.foundAt' || name === '发现日期') return [c.foundAt];
  const names = new Set([name, ...(definition?.legacyNames || [])]);
  if (definition) names.add(definition.name);
  return (record.fields || []).filter(field => definition
    ? (field.fieldId ? field.fieldId === definition.id : names.has(field.name))
    : field.name === name
  ).map(field => field.value);
}
function fieldValuesOf(name, excludeGroupIndex = -1) {
  const base = state.records.filter(isLive).filter(record => {
    if (!matchesFilterSlots(record, excludeGroupIndex)) return false;
    if (state.activeTags.size && ![...state.activeTags].every(id => record.tagIds.includes(id))) return false;
    return true;
  });
  const seen = new Set();
  for (const record of base) for (const value of valuesForRecordField(record, name)) {
    const clean = String(value || '').trim();
    if (clean && clean.length <= 120) seen.add(clean);
  }
  return [...seen].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN')).slice(0, 200);
}
// 某个筛选格已经选了哪个字段名（新格式是「名字\u0000值」，旧格式是 JSON 数组）
function fieldNameOfSlot(groupIndex) {
  const parsed = parseFieldValue(slotValueAt(groupIndex));
  return parsed && parsed.name ? parsed.name : '';
}

/* ---------- 筛选格：同维度可以放多个，各自独立取值 ---------- */
// 第 1 个格子沿用老字段（兼容快捷入口、类型页签、旧设置），第 2 个起放进 extraSlots。
function slotKey(dim, index) { return `${dim}#${index}`; }
function slotValue(dim, index) {
  if (index === 0) {
    if (dim === 'type') return state.type || 'all';
    if (dim === 'category') return state.category || '';
    if (dim === 'status') return state.status || '';
    if (dim === 'rights') return state.rights || '';
    if (dim === 'rating') return state.rating ? String(state.rating) : '';
    if (dim === 'sort') return state.sort || 'updated';
    if (dim === 'field') return state.filterField || '';
    if (dim === 'tag') return state.activeTags.size === 1 ? [...state.activeTags][0] : '';
    return '';
  }
  const raw = state.extraSlots[slotKey(dim, index)];
  if (raw === undefined || raw === null) return dim === 'type' ? 'all' : dim === 'sort' ? 'updated' : '';
  return String(raw);
}
function setSlotValue(dim, index, value) {
  if (index === 0) {
    if (dim === 'type') state.type = value || 'all';
    else if (dim === 'category') state.category = value || '';
    else if (dim === 'status') state.status = value || '';
    else if (dim === 'rights') state.rights = value || '';
    else if (dim === 'rating') state.rating = Number(value) || 0;
    else if (dim === 'sort') state.sort = value || 'updated';
    else if (dim === 'field') state.filterField = value || '';
    else if (dim === 'tag') state.activeTags = value ? new Set([value]) : new Set();
    return;
  }
  if (value === '' || value === null || value === undefined) delete state.extraSlots[slotKey(dim, index)];
  else state.extraSlots[slotKey(dim, index)] = String(value);
}
// 每个格子在「同维度」里的序号：第 1 个是 0，第 2 个是 1……
function slotIndexOf(groupIndex) {
  const dim = state.filterGroups[groupIndex];
  let n = 0;
  for (let i = 0; i < groupIndex; i++) if (state.filterGroups[i] === dim) n += 1;
  return n;
}
function setSlotValueAt(groupIndex, value) {
  setSlotValue(state.filterGroups[groupIndex], slotIndexOf(groupIndex), value);
}
function slotValueAt(groupIndex) {
  return slotValue(state.filterGroups[groupIndex], slotIndexOf(groupIndex));
}
function parseFieldValue(raw) {
  if (!raw) return null;
  let key = '', value = '';
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) [key, value] = parsed;
    else throw new Error('legacy');
  } catch {
    [key, value] = String(raw).split('\u0000');
  }
  const definition = fieldDefinitionForId(String(key)) || fieldDefinitionForName(String(key));
  return {
    fieldId: definition?.id || '',
    name: definition?.name || String(key || ''),
    value: String(value ?? ''),
  };
}
function recordHasFieldValue(record, raw) {
  const parsed = parseFieldValue(raw);
  if (!parsed || !parsed.name) return true;
  const values = valuesForRecordField(record, parsed.name).map(value => String(value || '').trim()).filter(Boolean);
  return parsed.value === '*' ? values.length > 0 : values.includes(String(parsed.value));
}
// 字段筛选值统一用 JSON 数组存：字段名里可能有分隔符，而 NUL 经过 innerHTML 会被浏览器改成 U+FFFD。
function encodeFieldValue(name, value) { const definition = fieldDefinitionForName(name); return JSON.stringify([definition?.id || name, String(value)]); }
function fieldValueLabel(raw) {
  const parsed = parseFieldValue(raw);
  if (!parsed) return '自定义字段';
  return parsed.value === '*' ? `字段：${parsed.name}（有值即可）`
    : `字段：${parsed.name} = ${String(parsed.value).length > 12 ? `${String(parsed.value).slice(0, 12)}…` : parsed.value}`;
}
function matchesFilterSlots(record, excludeGroupIndex = -1) {
  let ok = true;
  state.filterGroups.forEach((dim, groupIndex) => {
    if (!ok || groupIndex === excludeGroupIndex) return;
    const index = slotIndexOf(groupIndex);
    if (dim === 'tag' && index === 0) return; // 第 1 个标签格由上方标签条统一管
    let value = slotValueAt(groupIndex);
    if (value === '' || value === null || value === undefined) return;
    if (dim === 'sort') return;
    if (dim === 'type') { if (value !== 'all' && record.type !== value) ok = false; }
    else if (dim === 'category') { if (!categoryMatches(record, value)) ok = false; }
    else if (dim === 'status') { if (record.content.status !== value) ok = false; }
    else if (dim === 'rights') { if (record.content.rights !== value) ok = false; }
    else if (dim === 'rating') { if ((record.content.rating || 0) < Number(value)) ok = false; }
    else if (dim === 'tag') { if (!record.tagIds.includes(value)) ok = false; }
    else if (dim === 'field') { if (!recordHasFieldValue(record, value)) ok = false; }
  });
  return ok;
}
function allActiveSlots() {
  const out = [];
  state.filterGroups.forEach((dim, groupIndex) => {
    if (dim === 'tag') return;
    if (dim === 'sort') return;
    const value = slotValueAt(groupIndex);
    if (value !== '' && value !== 'all' && value !== null && value !== undefined) {
      out.push({ dim, groupIndex, value });
    }
  });
  if (state.activeTags.size) out.push({ dim: 'tag', groupIndex: -1, value: [...state.activeTags] });
  return out;
}
function hasAnyFilterSlot() { return allActiveSlots().length > 0; }
function sortSlotValue() {
  const index = state.filterGroups.indexOf('sort');
  return index >= 0 ? slotValueAt(index) : 'updated';
}

function filterGroupControl(key, groupIndex) {
  const label = FILTER_DIMENSIONS[key]?.label || key;
  const index = slotIndexOf(groupIndex);
  const current = slotValue(key, index);
  const dupNote = index > 0 ? '<em class="filter-dup">并列</em>' : '';
  const head = `<span>${esc(label)}${dupNote}<button type="button" class="filter-reset" data-reset-filter="${groupIndex}" aria-label="只重置这一项" title="只重置这一项">×</button></span>`;
  const select = (options, emptyText) => `<select data-filter-key="${key}" data-filter-slot="${groupIndex}">${emptyText !== null ? `<option value="" ${current === '' ? 'selected' : ''}>${esc(emptyText)}</option>` : ''}${options.map(([value, text]) => `<option value="${esc(value)}" ${current === String(value) ? 'selected' : ''}>${esc(text)}</option>`).join('')}</select>`;
  if (key === 'type') {
    return `<label class="filter-field">${head}${select([['all', '全部类型'], ...Object.entries(TYPES).map(([value, t]) => [value, t.short])], null)}</label>`;
  }
  if (key === 'category') {
    const options = state.categories.slice().sort((a, b) => categoryPath(a).localeCompare(categoryPath(b), 'zh-Hans-CN'))
      .map(c => [c.id, categoryPath(c)]);
    return `<label class="filter-field">${head}${select(options, '所有分类')}</label>`;
  }
  if (key === 'status') return `<label class="filter-field">${head}${select(STATUS, '所有状态')}</label>`;
  if (key === 'rights') return `<label class="filter-field">${head}${select(RIGHTS, '所有版权')}</label>`;
  if (key === 'sort') {
    if (index > 0) return `<label class="filter-field">${head}<span class="filter-locked">排序只认第一个排序格</span></label>`;
    return `<label class="filter-field">${head}${select(SORTS, null)}</label>`;
  }
  if (key === 'rating') {
    const options = [[0, '不限星级'], 1, 2, 3, 4, 5].map(n => [n, n === 0 ? '不限星级' : `${'★'.repeat(n)} 以上`]);
    return `<label class="filter-field">${head}${select(options, '不限星级')}</label>`;
  }
  if (key === 'field') {
    const parsed = parseFieldValue(current) || { name: '', value: '' };
    const names = allFieldNames();
    const nameSelect = `<select data-filter-field-name="${groupIndex}" aria-label="字段名">${['', ...names].map(n => `<option value="${esc(n)}" ${parsed.name === n ? 'selected' : ''}>${esc(n || '选择字段')}</option>`).join('')}</select>`;
    let valuesHtml = '<option value="">先选左边的字段</option>';
    if (parsed.name) {
      const star = encodeFieldValue(parsed.name, '*');
      const options = fieldValuesOf(parsed.name, groupIndex).map(v => [String(v), String(v).length > 24 ? `${String(v).slice(0, 24)}…` : String(v)]);
      const encoded = v => encodeFieldValue(parsed.name, v);
      valuesHtml = `<option value="">所有值</option><option value="${esc(star)}" ${current === star ? 'selected' : ''}>有值即可</option>`
        + options.map(([v, text]) => `<option value="${esc(encoded(v))}" ${current === encoded(v) ? 'selected' : ''}>${esc(text)}</option>`).join('');
    }
    return `<label class="filter-field filter-field-pair">${head}${nameSelect}<select data-filter-key="field" data-filter-slot="${groupIndex}">${valuesHtml}</select></label>`;
  }
  const tags = state.tags.slice().sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
  // 标签按组用 optgroup 分隔：组多、标签多的时候不用从头翻到尾。
  const byGroup = new Map();
  for (const t of tags) {
    const group = t.group && t.group !== '未分组' ? t.group : '未分组';
    if (!byGroup.has(group)) byGroup.set(group, []);
    byGroup.get(group).push(t);
  }
  const tagOptions = [...byGroup.entries()].map(([group, list]) => `<optgroup label="${esc(group)}">${list.map(t => `<option value="${esc(t.id)}" ${current === t.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</optgroup>`).join('');
  return `<label class="filter-field">${head}<select data-filter-key="tag" data-filter-slot="${groupIndex}"><option value="" ${current === '' ? 'selected' : ''}>${esc(state.activeTags.size > 1 ? `已选 ${state.activeTags.size} 个` : '所有标签')}</option>${tagOptions}</select></label>`;
}

function resetFilterKey(groupIndex) {
  const dim = state.filterGroups[groupIndex];
  if (!dim) return;
  const index = slotIndexOf(groupIndex);
  state.page = 1;
  state.activeShortcut = '';
  setSlotValue(dim, index, dim === 'type' ? 'all' : dim === 'sort' ? 'updated' : '');
  if (dim === 'tag' && index === 0) state.activeTags = new Set();
  renderLibrary();
}

function activeFilterChips() {
  const chips = [];
  state.filterGroups.forEach((dim, groupIndex) => {
    if (dim === 'tag' || dim === 'sort') return;
    const value = slotValueAt(groupIndex);
    if (value === '' || value === 'all' || value === null || value === undefined) return;
    let label = '';
    if (dim === 'type') label = `类型：${TYPES[value]?.short || value}`;
    else if (dim === 'category') label = `分类：${categoryPath(catOf(value))}`;
    else if (dim === 'status') label = `状态：${STATUS.find(x => x[0] === value)?.[1] || value}`;
    else if (dim === 'rights') label = `版权：${RIGHTS.find(x => x[0] === value)?.[1] || value}`;
    else if (dim === 'rating') label = `评分 ≥ ${value}`;
    else if (dim === 'tag') label = `标签：${tagOf(value)?.name || value}`;
    else if (dim === 'field') label = fieldValueLabel(value);
    if (label) chips.push([String(groupIndex), label]);
  });
  for (const id of state.activeTags) {
    const tag = tagOf(id);
    if (tag) chips.push([`tag:${id}`, `标签：${tag.name}`]);
  }
  return chips.map(([key, label]) => `<button class="filter-chip" data-chip-filter="${esc(key)}" title="取消这一项">${esc(label)}<i>×</i></button>`).join('');
}

function renderFilterGroups() {
  const grid = $('#filter-groups');
  if (!grid) return;
  grid.innerHTML = state.filterGroups.map((dim, groupIndex) => filterGroupControl(dim, groupIndex)).join('');
  const chips = $('#active-filter-chips');
  if (chips) {
    const html = activeFilterChips();
    chips.innerHTML = html;
    chips.classList.toggle('hidden', !html);
  }
}

/* ---------- 设置：折叠分区 ---------- */
// 设置页不再把所有开关平铺一遍：每个区块只留标题和一句说明，点开才展开。
// 标题写在 index.html 的 data-settings-* 上，改文案不用动 JS。
// 同时只开一个块，最后打开的是哪一块记在 localStorage，下次进来直接展开。
const SETTINGS_OPEN_KEY = 'shicang_settings_open';

function setSettingsOpen(section, open) {
  if (!section) return;
  section.classList.toggle('collapsed', !open);
  section.querySelector('.settings-toggle')?.setAttribute('aria-expanded', String(open));
  if (!open) return;
  const view = $('#settings-view');
  view?.querySelectorAll('section[data-settings]').forEach(other => {
    if (other === section) return;
    other.classList.add('collapsed');
    other.querySelector('.settings-toggle')?.setAttribute('aria-expanded', 'false');
  });
  try { localStorage.setItem(SETTINGS_OPEN_KEY, section.dataset.settings); } catch {}
}

function setupSettingsSections() {
  const view = $('#settings-view');
  if (!view || view.dataset.sectionsReady === '1') return;
  view.dataset.sectionsReady = '1';
  view.querySelectorAll('section[data-settings]').forEach(section => {
    const title = section.dataset.settingsTitle || '设置';
    const desc = section.dataset.settingsDesc || '';
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'settings-toggle';
    toggle.setAttribute('aria-expanded', 'false');
    toggle.innerHTML = `<span><b>${esc(title)}</b>${desc ? `<small>${esc(desc)}</small>` : ''}</span><i>›</i>`;
    toggle.addEventListener('click', () => {
      setSettingsOpen(section, section.classList.contains('collapsed'));
    });
    section.classList.add('settings-section', 'collapsed');
    section.prepend(toggle);
  });
  let last = '';
  try { last = localStorage.getItem(SETTINGS_OPEN_KEY) || ''; } catch {}
  if (last) setSettingsOpen(view.querySelector(`section[data-settings="${last}"]`), true);
}

function openSettingsSection(id) {
  setupSettingsSections();
  const section = document.querySelector(`#settings-view section[data-settings="${id}"]`);
  if (!section) return;
  setSettingsOpen(section, true);
  switchView('settings');
  requestAnimationFrame(() => section.scrollIntoView({ block: 'start', behavior: 'smooth' }));
}

function renderShortcutList() {
  const list = $('#shortcut-list');
  if (!list) return;
  list.innerHTML = state.shortcuts.map((s, index) => `<div class="shortcut-row">
    <span class="s-icon">${esc(s.icon || '◆')}</span>
    <b>${esc(s.label)}</b>
    <small>${esc(shortcutSummary(s))}</small>
    <span>
      <button data-shortcut-up="${esc(s.id)}" ${index === 0 ? 'disabled' : ''}>↑</button>
      <button data-shortcut-down="${esc(s.id)}" ${index === state.shortcuts.length - 1 ? 'disabled' : ''}>↓</button>
      <button data-shortcut-edit="${esc(s.id)}">编辑</button>
      <button data-shortcut-delete="${esc(s.id)}">删除</button>
    </span>
  </div>`).join('') || '<p class="hint">还没有快捷入口。点右上角「＋ 添加入口」。</p>';
}
async function makeCategoryShortcut(categoryId) {
  const category = catOf(categoryId);
  if (!category) return;
  const label = category.name;
  if (state.shortcuts.some(s => s.kind === 'filter' && s.filter?.categoryId === categoryId)) {
    toast('这个分类已经有快捷入口了');
    return;
  }
  state.shortcuts.push({ id: uid(), label, icon: '▰', kind: 'filter', filter: { categoryId } });
  await saveShortcuts();
  toast(`已加「${label}」到搜索框下方`);
}

async function saveShortcuts() {
  await setMeta('shortcuts', state.shortcuts);
  renderQuickBar();
  renderShortcutList();
}

/* ---------- 视图切换 ---------- */
function switchView(view) {
  state.view = view;
  document.body.dataset.view = view;
  $$('.view').forEach(v => v.classList.toggle('active', v.id === `${view}-view`));
  $$('.nav-item').forEach(b => b.classList.toggle('active', b.dataset.nav === view));
  if (location.hash !== `#${view}`) history.replaceState(null, '', `#${view}`);
  window.scrollTo({ top: 0 });
  if (view === 'data') renderSnapshotRow();
}

/* ---------- 头像 ---------- */
const AVATAR_KEY = 'micang-avatar';
function renderAvatar() {
  const data = localStorage.getItem(AVATAR_KEY);
  const mark = $('#brand-mark');
  const preview = $('#avatar-preview');
  if (mark) mark.innerHTML = data ? `<img src="${data}" alt="">` : '米';
  if (preview) preview.innerHTML = data ? `<img src="${data}" alt="">` : '米';
}
async function setAvatar(file) {
  try {
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
    const img = new Image();
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = url; });
    const size = 192;
    const canvas = document.createElement('canvas');
    canvas.width = size; canvas.height = size;
    const scale = Math.max(size / img.width, size / img.height);
    const w = img.width * scale, h = img.height * scale;
    canvas.getContext('2d').drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
    localStorage.setItem(AVATAR_KEY, canvas.toDataURL('image/jpeg', 0.85));
    renderAvatar();
    toast('头像已更新');
  } catch {
    toast('头像读取失败，换一张试试', 3000, 'error');
  }
}

/* ---------- 全部标签弹层 ---------- */
function openTagDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'sheet compact-sheet tag-sheet';
  const groups = [...new Set(state.tags.map(t => t.group || '未分组'))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  dialog.innerHTML = `<div class="sheet-head"><div><p class="eyebrow">TAGS</p><h2>全部标签</h2></div><button class="icon-btn" data-close>×</button></div>
    <div class="sheet-body">${groups.map(group => `<div class="tag-group-title">${esc(group)}</div><div class="tag-dialog-list">${
      state.tags.filter(t => (t.group || '未分组') === group).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'))
        .map(t => `<button class="tag-chip ${state.activeTags.has(t.id) ? 'on' : ''}" data-pick-tag="${esc(t.id)}">${esc(t.name)}</button>`).join('')
    }</div>`).join('') || '<p class="hint">还没有标签。</p>'}</div>
    <div class="sheet-foot"><button class="ghost-btn" data-clear>清除标签筛选</button><button class="primary-btn" data-close>完成</button></div>`;
  document.body.appendChild(dialog);
  dialog.addEventListener('click', event => {
    const pick = event.target.closest('[data-pick-tag]');
    if (pick) {
      const id = pick.dataset.pickTag;
      state.activeTags.has(id) ? state.activeTags.delete(id) : state.activeTags.add(id);
      pick.classList.toggle('on', state.activeTags.has(id));
      renderLibrary();
      return;
    }
    if (event.target.closest('[data-clear]')) { state.activeTags.clear(); renderLibrary(); dialog.querySelectorAll('[data-pick-tag]').forEach(b => b.classList.remove('on')); return; }
    if (event.target.closest('[data-close]')) dialog.close();
  });
  dialog.addEventListener('close', () => setTimeout(() => dialog.remove(), 120));
  dialog.showModal();
}

/* ---------- 筛选组与编辑界面自定义 ---------- */
function openFilterGroupDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'sheet compact-sheet';
  dialog.innerHTML = `<div class="sheet-head"><div><p class="eyebrow">FILTERS</p><h2>自定义筛选组</h2></div><button class="icon-btn" data-close>×</button></div>
    <div class="sheet-body">
      <p class="hint">六组筛选排成两行，下面决定每一格显示什么、按什么顺序。</p>
      <div id="filter-group-rows">${state.filterGroups.map((key, index) => `<div class="config-row" data-group-row="${index}">
        <span class="config-index">${index + 1}</span>
        <select data-group-key>${Object.entries(FILTER_DIMENSIONS).map(([value, dim]) => `<option value="${value}" ${key === value ? 'selected' : ''}>${esc(dim.label)}</option>`).join('')}</select>
        <button data-group-up ${index === 0 ? 'disabled' : ''}>↑</button>
        <button data-group-down ${index === state.filterGroups.length - 1 ? 'disabled' : ''}>↓</button>
      </div>`).join('')}</div>
      <p class="hint">想只看五个？把多余的一格改成重复维度也没关系，重复的会一起生效。</p>
    </div>
    <div class="sheet-foot"><button class="secondary-btn" data-close>取消</button><button class="primary-btn" data-save>保存</button></div>`;
  document.body.appendChild(dialog);
  dialog.addEventListener('click', async event => {
    if (event.target.closest('[data-close]')) { dialog.close(); return; }
    const up = event.target.closest('[data-group-up]');
    const down = event.target.closest('[data-group-down]');
    if (up || down) {
      const row = event.target.closest('[data-group-row]');
      const index = Number(row.dataset.groupRow);
      const target = up ? index - 1 : index + 1;
      if (target < 0 || target >= state.filterGroups.length) return;
      const keys = [...dialog.querySelectorAll('[data-group-key]')].map(sel => sel.value);
      [keys[index], keys[target]] = [keys[target], keys[index]];
      state.filterGroups = keys;
      await setMeta('filterGroups', keys);
      dialog.close();
      dialog.remove();
      openFilterGroupDialog();
      renderFilterGroups();
      return;
    }
    if (event.target.closest('[data-save]')) {
      state.filterGroups = [...dialog.querySelectorAll('[data-group-key]')].map(sel => sel.value);
      await setMeta('filterGroups', state.filterGroups);
      for (const key of Object.keys(state.extraSlots)) {
        const [dim, idx] = key.split('#');
        const count = state.filterGroups.filter(x => x === dim).length;
        if (Number(idx) > count - 1) delete state.extraSlots[key];
      }
      renderFilterGroups();
      toast('筛选组已保存');
      dialog.close();
    }
  });
  dialog.addEventListener('close', () => setTimeout(() => dialog.remove(), 120));
  dialog.showModal();
}

function openEditorLayoutDialog() {
  const dialog = document.createElement('dialog');
  dialog.className = 'sheet compact-sheet';
  dialog.innerHTML = `<div class="sheet-head"><div><p class="eyebrow">FORM</p><h2>编辑界面字段</h2></div><button class="icon-btn" data-close>×</button></div>
    <div class="sheet-body">
      <p class="hint">取消勾选的块不会出现在编辑页。自定义字段和保存按钮永远保留，想加什么随时加。</p>
      ${EDITOR_BLOCKS.map(([key, label]) => `<label class="check-row"><input type="checkbox" data-block="${key}" ${state.editorHidden.has(key) ? '' : 'checked'}><span>${esc(label)}</span></label>`).join('')}
    </div>
    <div class="sheet-foot"><button class="secondary-btn" data-close>取消</button><button class="primary-btn" data-save>保存</button></div>`;
  document.body.appendChild(dialog);
  dialog.addEventListener('click', async event => {
    if (event.target.closest('[data-close]')) { dialog.close(); return; }
    if (!event.target.closest('[data-save]')) return;
    const hidden = [...dialog.querySelectorAll('[data-block]')].filter(box => !box.checked).map(box => box.dataset.block);
    state.editorHidden = new Set(hidden);
    await setMeta('editorHidden', hidden);
    renderLayoutSummary();
    toast('编辑界面已更新');
    dialog.close();
  });
  dialog.addEventListener('close', () => setTimeout(() => dialog.remove(), 120));
  dialog.showModal();
}

function renderLayoutSummary() {
  const el = $('#editor-layout-summary');
  if (!el) return;
  const hidden = EDITOR_BLOCKS.filter(([key]) => state.editorHidden.has(key)).map(([, label]) => label);
  el.textContent = hidden.length ? `已隐藏：${hidden.join('、')}。自定义字段与备注口子仍保留。` : '全部字段都显示。备注固定在编辑页最底部。';
}

function renderFieldNames() {
  const names = new Set(state.fieldNames || []);
  for (const field of state.fieldDefinitions?.fields || []) {
    names.add(field.name);
    for (const alias of field.legacyNames || []) names.add(alias);
  }
  const values = [...names].filter(Boolean);
  const box = $('#field-name-list');
  if (box) box.innerHTML = values.map(name => `<span class="field-chip">${esc(name)}</span>`).join('');
  const list = $('#field-name-options');
  if (list) list.innerHTML = values.map(name => `<option value="${esc(name)}"></option>`).join('');
}

async function addFieldName(name) {
  const clean = String(name || '').trim().slice(0, 40);
  if (!clean) return;
  if (!state.fieldNames.includes(clean)) {
    state.fieldNames.push(clean);
    await setMeta('fieldNames', state.fieldNames);
  }
  renderFieldNames();
}

function fieldDefinitionForName(name) {
  const key = String(name || '').trim().normalize('NFKC').toLocaleLowerCase();
  return (state.fieldDefinitions?.fields || []).find(field =>
    [field.name, ...(field.legacyNames || [])]
      .some(candidate => String(candidate || '').trim().normalize('NFKC').toLocaleLowerCase() === key)) || null;
}
function fieldDefinitionForId(id) {
  return (state.fieldDefinitions?.fields || []).find(field => field.id === id) || null;
}
function renderFieldDefinitions() {
  const box = $('#field-definition-list');
  if (!box) return;
  const fields = [...(state.fieldDefinitions?.fields || [])]
    .sort((a, b) => Number(a.archived) - Number(b.archived) || a.order - b.order || a.name.localeCompare(b.name, 'zh-Hans-CN'));
  const mediaNames = { image: '图片', video: '视频', text: '文本', web: '网址' };
  box.innerHTML = fields.map(field => {
    const scopes = field.appliesTo.map(key => mediaNames[key]).filter(Boolean).join(' / ') || '全部';
    const flags = [
      field.visible && !field.archived ? '编辑显示' : '编辑隐藏',
      field.filterable && !field.archived ? '参与筛选' : '不参与筛选',
      field.shortcutEligible && !field.archived ? '可存为快捷入口' : '不用于快捷入口',
    ];
    return `<div class="field-definition-row ${field.archived ? 'is-archived' : ''}">
      <div class="field-definition-main">
        <div class="field-definition-title">${esc(field.name)}
          <span class="badge">${field.kind === 'builtin' ? '系统' : '自定义'}</span>
          ${field.archived ? '<span class="badge">已停用</span>' : ''}
        </div>
        <div class="field-definition-meta">${esc(scopes)} · ${esc(field.type)}${field.type === 'select' ? ` · ${field.options.length} 个选项` : ''}</div>
        <div class="field-definition-flags">${flags.map(flag => `<span>${flag}</span>`).join('')}</div>
      </div>
      <div class="field-definition-actions">
        <button class="ghost-btn" data-field-edit="${esc(field.id)}">设置</button>
        ${field.kind === 'custom' ? field.archived
          ? `<button class="small-btn" data-field-restore="${esc(field.id)}">恢复</button>`
          : `<button class="ghost-btn" data-field-archive="${esc(field.id)}">停用</button>` : ''}
      </div>
    </div>`;
  }).join('') || '<p class="hint">还没有栏目定义。</p>';
}
function openFieldDefinitionDialog(id = null) {
  const existing = id ? fieldDefinitionForId(id) : null;
  if (id && !existing) return;
  const builtin = existing?.kind === 'builtin';
  const mediaNames = { image: '图片', video: '视频', text: '文本', web: '网址' };
  const dialog = document.createElement('dialog');
  dialog.className = 'sheet compact-sheet';
  const selectedTypes = existing?.appliesTo || ['image', 'video', 'text', 'web'];
  dialog.innerHTML = `<form id="field-definition-form">
    <div class="sheet-head"><div><p class="eyebrow">FIELD TEMPLATE</p><h2>${existing ? '设置栏目' : '新增栏目'}</h2></div><button type="button" class="icon-btn" data-close>×</button></div>
    <div class="sheet-body field-template-form-grid">
      <label class="field"><span>栏目名称</span><input id="field-def-name" maxlength="60" required value="${esc(existing?.name || '')}" placeholder="例如：作者、摄影师、出版社"></label>
      <label class="field"><span>输入方式</span><select id="field-def-type" ${builtin ? 'disabled' : ''}>
        ${FIELD_TYPES.map(type => `<option value="${type}" ${(existing?.type || 'text') === type ? 'selected' : ''}>${({text:'文本',number:'数字',date:'日期',url:'网址',select:'单选'})[type]}</option>`).join('')}
      </select></label>
      <div class="field"><span>适用媒体类型</span><div class="field-template-checks">
        ${Object.entries(mediaNames).map(([key,label]) => `<label class="check-row"><input type="checkbox" data-field-media="${key}" ${selectedTypes.includes(key) ? 'checked' : ''} ${builtin ? 'disabled' : ''}><span>${label}</span></label>`).join('')}
      </div></div>
      <label class="field" id="field-def-options-wrap" ${(!builtin && existing?.type === 'select') ? '' : 'hidden'}><span>单选选项（每行一个）</span><textarea id="field-def-options" rows="4" placeholder="选项一\n选项二\n选项三">${esc((existing?.options || []).join('\n'))}</textarea></label>
      <label class="field"><span>输入提示</span><input id="field-def-placeholder" maxlength="120" value="${esc(existing?.placeholder || '')}" placeholder="给录入者看的简短提示"></label>
      <div class="field"><span>使用位置（分别控制）</span>
        <label class="check-row"><input id="field-def-visible" type="checkbox" ${existing?.visible !== false ? 'checked' : ''}><span>在编辑页显示</span></label>
        <label class="check-row"><input id="field-def-filterable" type="checkbox" ${existing?.filterable !== false ? 'checked' : ''}><span>参与筛选</span></label>
        <label class="check-row"><input id="field-def-shortcut" type="checkbox" ${existing?.shortcutEligible !== false ? 'checked' : ''}><span>允许保存为快捷入口</span></label>
      </div>
      ${builtin ? '<p class="hint">系统栏目受保护，不能删除或改变底层数据类型。</p>' : '<p class="hint">停用栏目只会隐藏入口，已有资料中的值仍会保留。</p>'}
    </div>
    <div class="sheet-foot"><button type="button" class="secondary-btn" data-close>取消</button><button type="submit" class="primary-btn">保存栏目</button></div>
  </form>`;
  document.body.appendChild(dialog);
  const typeSelect = $('#field-def-type', dialog);
  typeSelect.addEventListener('change', () => {
    $('#field-def-options-wrap', dialog).hidden = typeSelect.value !== 'select';
  });
  dialog.addEventListener('click', event => {
    if (event.target.closest('[data-close]')) dialog.close();
  });
  $('#field-definition-form', dialog).addEventListener('submit', async event => {
    event.preventDefault();
    const name = $('#field-def-name', dialog).value.trim();
    if (!name) return;
    const appliesTo = [...dialog.querySelectorAll('[data-field-media]:checked')].map(input => input.dataset.fieldMedia);
    const nextScope = builtin ? existing.appliesTo : appliesTo;
    if (!nextScope.length) { toast('至少选择一种适用媒体类型', 2800, 'error'); return; }
    const normalizedName = name.normalize('NFKC').toLocaleLowerCase();
    const duplicate = (state.fieldDefinitions.fields || []).find(field =>
      field.id !== existing?.id && !field.archived
      && [field.name, ...(field.legacyNames || [])]
        .some(candidate => candidate.normalize('NFKC').toLocaleLowerCase() === normalizedName)
      && field.appliesTo.some(type => nextScope.includes(type)));
    if (duplicate) { toast('这个媒体范围里已经有同名栏目，请换个名称', 3200, 'error'); return; }
    const selectedOptions = !builtin && typeSelect.value === 'select'
      ? $('#field-def-options', dialog).value.split('\n').map(value => value.trim()).filter(Boolean)
      : (existing?.options || []);
    if (!builtin && typeSelect.value === 'select' && !selectedOptions.length) {
      toast('单选栏目至少需要一个选项', 3000, 'error');
      return;
    }
    const legacyNames = [...(existing?.legacyNames || [])];
    if (existing && existing.name !== name && !legacyNames.includes(existing.name)) legacyNames.push(existing.name);
    const definition = normalizeFieldDefinition({
      ...(existing || {}),
      id: existing?.id || uid(),
      name,
      type: builtin ? existing.type : typeSelect.value,
      appliesTo: nextScope,
      visible: $('#field-def-visible', dialog).checked,
      filterable: $('#field-def-filterable', dialog).checked,
      shortcutEligible: $('#field-def-shortcut', dialog).checked,
      placeholder: $('#field-def-placeholder', dialog).value,
      options: selectedOptions,
      legacyNames,
      customized: builtin ? true : false,
      archived: existing?.archived || false,
      order: existing?.order ?? (state.fieldDefinitions.fields.length + 1) * 10,
    });
    const fields = [...state.fieldDefinitions.fields];
    const index = fields.findIndex(field => field.id === definition.id);
    if (index >= 0) fields[index] = definition;
    else fields.push(definition);
    state.fieldDefinitions = normalizeFieldDefinitions({ fields });
    await setMeta('fieldDefinitions', state.fieldDefinitions);
    renderFieldDefinitions();
    renderFieldNames();
    renderFilterGroups();
    dialog.close();
    toast('栏目模板已保存');
  });
  dialog.addEventListener('close', () => setTimeout(() => dialog.remove(), 120));
  dialog.showModal();
}
async function exportFieldTemplate() {
  const document = {
    format: 'micang-field-template',
    schemaVersion: 1,
    exportedAt: now(),
    fieldDefinitions: normalizeFieldDefinitions(state.fieldDefinitions),
  };
  const blob = new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `米仓-栏目模板-${today()}.json`);
  toast('栏目模板已导出');
}
async function importFieldTemplate(file, mode = 'merge') {
  if (!file) return;
  try {
    const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
    let raw;
    if (head[0] === 0x50 && head[1] === 0x4B) {
      const entries = await readZip(file);
      if (!entries.has('field-definitions.json')) {
        throw new Error('这个 ZIP 中没有栏目模板；请选择完整备份的第 1 卷或所选资料包。');
      }
      raw = JSON.parse(await entries.get('field-definitions.json').text());
    } else {
      const document = JSON.parse(await file.text());
      raw = document.fieldDefinitions || document;
    }
    if (!raw || !Array.isArray(raw.fields)) throw new Error('文件中没有有效的栏目定义');
    const incoming = normalizeFieldDefinitions(raw);
    const merged = mergeFieldDefinitions(state.fieldDefinitions, incoming);
    const replacementCount = incoming.fields.filter(field => field.kind === 'custom').length;
    const accepted = await askConfirm(
      mode === 'replace'
        ? `将用文件中的模板替换本机模板（包含 ${replacementCount} 个自定义栏目）。不会删除任何资料值；未匹配的历史字段仍会保留为其他字段。是否继续？`
        : `将补充 ${merged.added} 个栏目定义；发现 ${merged.conflicts} 项 ID 或名称冲突时保留本机定义。不会删除现有栏目或资料值。是否继续？`,
      mode === 'replace' ? '替换模板' : '合并栏目模板',
    );
    if (!accepted) return;
    state.fieldDefinitions = mode === 'replace' ? incoming : (merged.definitions || normalizeFieldDefinitions({}));
    await setMeta('fieldDefinitions', state.fieldDefinitions);
    renderFieldDefinitions();
    renderFieldNames();
    renderFilterGroups();
    toast(mode === 'replace'
      ? `模板已替换：${replacementCount} 个自定义栏目`
      : `模板已合并：新增 ${merged.added} 项，冲突 ${merged.conflicts} 项`);
  } catch (error) {
    toast(`导入模板失败：${error.message}`, 4200, 'error');
  }
}

async function archiveFieldDefinition(id, archived) {
  const field = fieldDefinitionForId(id);
  if (!field || field.kind === 'builtin') return;
  state.fieldDefinitions = normalizeFieldDefinitions({
    fields: state.fieldDefinitions.fields.map(item => item.id === id
      ? { ...item, archived: Boolean(archived) } : item),
  });
  await setMeta('fieldDefinitions', state.fieldDefinitions);
  renderFieldDefinitions();
  renderFieldNames();
  renderFilterGroups();
  toast(archived ? '栏目已停用，历史值仍保留' : '栏目已恢复');
}

function applyEditorLayout() {
  const hide = key => state.editorHidden.has(key);
  const map = {
    title: $('#title')?.closest('.field'),
    type: $('.type-picker')?.closest('.field'),
    author: $('#author')?.closest('.two-fields'),
    links: $('#links-field'),
    files: $('#files-field'),
    text: $('#text-field'),
    category: $('#category-row'),
    more: $('.more-fields'),
    custom: $('#custom-fields-field'),
    note: $('#note-field'),
  };
  for (const [key, el] of Object.entries(map)) {
    if (el) el.classList.toggle('hidden', hide(key));
  }
  const tagGroup = $('#tag-group-field');
  if (tagGroup) tagGroup.classList.toggle('hidden', hide('category'));
  const builtinVisibility = [
    ['builtin:title', '#title', 'title'],
    ['builtin:type', '.type-picker', 'type'],
    ['builtin:author', '#author', 'author'],
    ['builtin:source', '#source', 'author'],
    ['builtin:category', '#category', 'category'],
    ['builtin:tags', '#tags', 'category'],
    ['builtin:series', '#series', 'more'],
    ['builtin:status', '#status', 'more'],
    ['builtin:foundAt', '#found-at', 'more'],
  ];
  for (const [id, selector, block] of builtinVisibility) {
    const field = fieldDefinitionForId(id);
    const element = $(selector)?.closest('.field');
    if (element) element.classList.toggle('hidden', hide(block) || field?.visible === false);
  }
}

/* ---------- 程序包 ---------- */
async function downloadAppPackage() {
  const files = [
    'index.html', 'styles.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png',
    'src/app.js', 'src/db.js', 'src/model.js', 'src/backup.js', 'src/zip.js', 'src/docs.js',
    'src/platform.js', 'src/media.js', 'src/importer.js', 'src/merge.js', 'src/safety.js', 'sw.js',
    'README.md', 'CHANGELOG.md', 'STATUS.md',
    'docs/ARCHITECTURE.md', 'docs/DATA_SCHEMA.md', 'docs/BACKUP_FORMAT.md', 'docs/DEVELOPMENT.md',
    'docs/TESTING.md', 'docs/AI_HANDOFF.md', 'docs/EXTENDING.md', 'docs/USER_GUIDE.md',
  ];
  toast('正在打包程序文件…', 4000);
  try {
    const entries = [];
    for (const path of files) {
      const response = await fetch(new URL(path, location.href).href, { cache: 'no-cache' });
      if (!response.ok) continue;
      entries.push({ name: path, data: await response.blob() });
    }
    if (!entries.length) throw new Error('没有取到任何程序文件');
    const blob = await buildZip(entries);
    downloadBlob(blob, `米仓-程序包-${APP_VERSION}.zip`);
    toast(`程序包已生成：${formatSize(blob.size)}`, 4000);
  } catch (error) {
    toast(`打包失败：${error.message}`, 4500, 'error');
  }
}

/* ---------- 自定义字段 ---------- */
function renderTemplateFields(record, mediaType = record?.type || 'image') {
  const box = $('#template-fields');
  const legacyBox = $('#custom-fields');
  if (!box || !legacyBox) return;
  const existingFields = Array.isArray(record?.fields) ? record.fields : [];
  const consumed = new Set();
  const definitions = (state.fieldDefinitions?.fields || []).filter(field =>
    field.kind === 'custom' && field.visible && !field.archived && field.appliesTo.includes(mediaType)
  );
  box.innerHTML = definitions.map(field => {
    const index = existingFields.findIndex((item, i) => !consumed.has(i) && (
      item.fieldId === field.id
      || (!item.fieldId && (item.name === field.name || (field.legacyNames || []).includes(item.name)))
    ));
    const old = index >= 0 ? existingFields[index] : null;
    if (index >= 0) consumed.add(index);
    const value = old?.value ?? '';
    const control = field.type === 'select'
      ? `<select data-template-value ${field.required ? 'required' : ''}>${[
          '<option value="">请选择</option>',
          ...(value && !(field.options || []).includes(String(value)) ? [`<option value="${esc(value)}" selected>${esc(value)}（历史值）</option>`] : []),
          ...(field.options || []).map(option => `<option value="${esc(option)}" ${String(value) === option ? 'selected' : ''}>${esc(option)}</option>`),
        ].join('')}</select>`
      : `<input data-template-value type="${({number:'number',date:'date',url:'url',text:'text'})[field.type] || 'text'}" value="${esc(value)}" placeholder="${esc(field.placeholder || '')}" ${field.required ? 'required' : ''}>`;
    return `<div class="template-field-row" data-template-field-id="${esc(field.id)}" data-template-field-name="${esc(field.name)}" data-template-field-type="${esc(field.type)}">
      <label><span>${esc(field.name)}${field.required ? ' · 必填' : ''}</span>${control}</label>
    </div>`;
  }).join('') || '<p class="template-field-empty">当前媒体类型没有启用的自定义栏目。</p>';
  legacyBox.innerHTML = '';
  existingFields.forEach((field, index) => {
    if (!consumed.has(index)) addCustomFieldRow(field.name, field.value, field.type, field.fieldId || '');
  });
  syncCustomFieldsEmpty();
}
function addCustomFieldRow(name = '', value = '', type = 'text', fieldId = '') {
  const box = $('#custom-fields');
  if (!box) return;
  const row = document.createElement('div');
  row.className = 'custom-field-row';
  row.dataset.fieldRow = '1';
  row.dataset.name = name;
  row.dataset.value = value;
  row.dataset.type = type;
  if (fieldId) row.dataset.fieldId = fieldId;
  row.innerHTML = `<input class="cf-name" data-field-part="name" placeholder="字段名，例如 出版社" value="${esc(name)}" autocomplete="off" list="field-name-options">
    <input class="cf-value" data-field-part="value" placeholder="内容，例如 中华书局" value="${esc(value)}" autocomplete="off">
    <button type="button" class="cf-remove" data-remove-field aria-label="删除字段">×</button>`;
  box.appendChild(row);
  syncCustomFieldsEmpty();
}
function syncCustomFieldsEmpty() {
  const box = $('#custom-fields');
  const empty = $('#custom-fields-empty');
  if (!box || !empty) return;
  empty.classList.toggle('hidden', box.querySelectorAll('[data-field-row]').length > 0);
}
function readCustomFields() {
  const templateFields = [...$('#template-fields')?.querySelectorAll('[data-template-field-id]') || []]
    .map(row => ({
      fieldId: row.dataset.templateFieldId,
      name: row.dataset.templateFieldName || '',
      value: (row.querySelector('[data-template-value]')?.value || '').trim(),
      type: row.dataset.templateFieldType || 'text',
    }))
    .filter(field => field.name && field.value !== '');
  const legacyFields = [...$('#custom-fields')?.querySelectorAll('[data-field-row]') || []]
    .map(row => {
      const name = (row.querySelector('[data-field-part="name"]')?.value || '').trim();
      const definition = fieldDefinitionForName(name);
      const fieldId = row.dataset.fieldId || (definition?.kind === 'custom' ? definition.id : '');
      return {
        ...(fieldId ? { fieldId } : {}),
        name,
        value: (row.querySelector('[data-field-part="value"]')?.value || '').trim(),
        type: row.dataset.type || definition?.type || 'text',
      };
    })
    .filter(field => field.name);
  return [...templateFields, ...legacyFields];
}

/* ---------- 文本与电子书导入 ---------- */
async function importTextFile(file) {
  const note = $('#text-import-note');
  note.textContent = '正在读取…';
  try {
    const result = await extractText(file);
    if (result.title && !$('#title').value.trim()) $('#title').value = result.title.slice(0, 180);
    if (result.cover && typeof File !== 'undefined') {
      const coverFile = new File([result.cover], result.coverName || 'epub-cover.jpg', { type: result.coverType || 'image/jpeg' });
      state.pendingFiles.push(coverFile);
      if (!state.editing.coverAssetId && state.pendingCoverIndex === null) state.pendingCoverIndex = state.pendingFiles.length - 1;
      renderEditorAssets();
      updateTypeFields();
    }
    state.chapters = (result.chapters || []).map(ch => ({ title: ch.title, text: ch.text }));
    state.chapterPick = new Set(state.chapters.map((_, i) => i));
    if (!state.chapters.length && result.text) {
      $('#text-content').value = result.text;
    } else if (state.chapters.length) {
      applyChapterPick();
    }
    renderChapterList();
    const kindLabel = { plain: '纯文本', html: '网页', epub: 'EPUB 电子书', docx: 'Word 文档', pdf: 'PDF' }[result.kind] || '文件';
    note.textContent = (result.note
      || `${kindLabel}：${state.chapters.length ? `识别到 ${state.chapters.length} 章` : `正文约 ${result.text.length} 字`}`)
      + (result.cover ? ' · 已提取 EPUB 封面' : '');
    if (result.kind === 'pdf') {
      // PDF 取不到文字：至少把原文件存成附件，别丢
      state.pendingFiles.push(file);
      renderEditorAssets();
      updateTypeFields();
    }
    toast('文本已导入');
  } catch (error) {
    note.textContent = `读取失败：${error.message}`;
    toast(`读取失败：${error.message}`, 4000, 'error');
  }
}
function applyChapterPick() {
  const picked = state.chapters.filter((_, i) => state.chapterPick.has(i));
  $('#text-content').value = (picked.length ? picked : state.chapters)
    .map(ch => `【${ch.title}】\n${ch.text}`).join('\n\n');
}
function renderChapterList() {
  const box = $('#chapter-list');
  if (!box) return;
  if (!state.chapters.length) { box.innerHTML = ''; return; }
  box.innerHTML = `<div class="chapter-head"><b>${state.chapters.length} 章</b><button type="button" class="text-btn" data-chapter-all>全选</button></div>
    <div class="chapter-range-pick"><span>按章节范围导入</span><input id="chapter-range-from" type="number" min="1" max="${state.chapters.length}" value="1" aria-label="起始章节"><i>至</i><input id="chapter-range-to" type="number" min="1" max="${state.chapters.length}" value="${state.chapters.length}" aria-label="结束章节"><button type="button" class="small-btn" data-chapter-range>应用</button></div>
    <div class="chapter-scroll">${state.chapters.map((ch, index) => `<label class="chapter-row"><input type="checkbox" data-chapter-toggle="${index}" ${state.chapterPick.has(index) ? 'checked' : ''}><span>${esc(ch.title)}</span><small>${ch.text.length} 字</small></label>`).join('')}</div>`;
}

/* ---------- 视频保存方式 ---------- */
function currentVideoMode() {
  return $('input[name="video-mode"]:checked')?.value || 'full';
}
function clipTimeSeconds(which) {
  const parts = $('[data-clip-time]').filter(input => input.dataset.clipTime === which);
  const get = unit => Number(parts.find(input => input.dataset.unit === unit)?.value) || 0;
  return get('h') * 3600 + get('m') * 60 + get('s');
}
function setClipTimeParts(startSeconds = 0, endSeconds = 8) {
  for (const [which, total] of [['start', startSeconds], ['end', endSeconds]]) {
    const safe = Math.max(0, Math.floor(Number(total) || 0));
    const values = { h: Math.floor(safe / 3600), m: Math.floor((safe % 3600) / 60), s: safe % 60 };
    for (const input of $('[data-clip-time]').filter(item => item.dataset.clipTime === which)) {
      input.value = String(values[input.dataset.unit] ?? 0);
    }
  }
  syncClipTimeFields();
}
function syncClipTimeFields() {
  const start = clipTimeSeconds('start'), end = clipTimeSeconds('end');
  $('#clip-from').value = String(start);
  $('#clip-length').value = String(Math.max(0, end - start));
}
function updateVideoModeFields() {
  const mode = currentVideoMode();
  $('#clip-range').classList.toggle('hidden', mode !== 'clip');
  $('#frame-count-field').classList.toggle('hidden', mode !== 'frames');
  const support = canClipVideo();
  const note = $('#clip-support-note');
  if (note) note.textContent = support ? '截取指定秒数，转成 WebM（体积小很多）' : '当前浏览器不支持截取，只能用「原样保存」或「只留截图」';
  const clipRadio = document.querySelector('input[name="video-mode"][value="clip"]');
  if (clipRadio) clipRadio.disabled = !support;
  if (!support && mode === 'clip') {
    document.querySelector('input[name="video-mode"][value="full"]').checked = true;
    $('#clip-range').classList.add('hidden');
  }
  $('#video-mode-hint').textContent = support
    ? '使用 时:分:秒 设置开始和结束位置；例如 01:15:30。截取片段会转成 WebM。'
    : '当前浏览器不能截取片段，但可以只留几张截图。';
  syncClipTimeFields();
}

/* ---------- 编辑器 ---------- */
function updateTypeFields() {
  const type = $('input[name="type"]:checked').value;
  // 主类型只决定列表中的主标签，不决定记录能否同时包含其它内容。
  // 三类内容入口始终可见，避免切换类型后无法补充/编辑已有内容。
  $('#files-field').classList.remove('hidden');
  $('#text-field').classList.remove('hidden');
  $('#links-field').classList.remove('hidden');
  $('#files-label').textContent = type === 'video' ? '附件（视频为主，也可混合图片）' : '附件（图片 / 视频，可混合）';
  $('#attachments').accept = type === 'video' ? 'video/*,image/*' : 'image/*,video/*';
  const modeBlock = $('#video-mode');
  if (modeBlock) modeBlock.hidden = !(type === 'video' || state.pendingFiles.some(f => (f.type || '').startsWith('video/')));
  const tools = $('#video-tools');
  if (tools) {
    tools.hidden = videoSourcesForEditor().length === 0;
  }
  const btn = $('#video-poster');
  if (btn) {
    const vids = videoSourcesForEditor();
    btn.textContent = vids.length > 1 ? `▶ 从视频取一帧（${vids.length} 个可选）` : '▶ 从视频里取一帧当封面';
  }
  if (modeBlock && !modeBlock.hidden) updateVideoModeFields();
}

const pendingPreview = new Map();
function pendingUrl(file) {
  if (!pendingPreview.has(file)) pendingPreview.set(file, URL.createObjectURL(file));
  return pendingPreview.get(file);
}
function clearPendingPreview() {
  for (const url of pendingPreview.values()) URL.revokeObjectURL(url);
  pendingPreview.clear();
}
function renderEditorAssets() {
  const record = state.editing;
  const saved = (record?.assetIds || []).filter(id => !state.removedAssetIds.has(id)).map(assetOf).filter(Boolean);
  const pending = state.pendingFiles;
  const html = [
    ...saved.map(a => {
      const isCover = state.pendingCoverIndex === null && record.coverAssetId === a.id;
      return `<figure class="asset-thumb ${isCover ? 'is-cover' : ''}">
        ${a.hasThumb || a.mime.startsWith('image/') ? `<img data-cover="${esc(a.id)}" alt="">` : `<div class="file-placeholder">${a.mime.startsWith('video/') ? '▶' : '▧'}<small>取封面中…</small></div>`}
        <button type="button" class="rm" data-remove-asset="${esc(a.id)}" aria-label="移除">×</button>
        <figcaption>${esc(a.name)}</figcaption>
        <button type="button" class="cover-pick ${isCover ? 'on' : ''}" data-set-cover="${esc(a.id)}">${isCover ? '当前封面' : '设为封面'}</button>
      </figure>`;
    }),
    ...pending.map((f, i) => {
      const isCover = state.pendingCoverIndex === i;
      const url = f.type.startsWith('image/') ? pendingUrl(f) : '';
      return `<figure class="asset-thumb ${isCover ? 'is-cover' : ''}">
        ${url ? `<img src="${url}" alt="">` : `<div class="file-placeholder">${f.type.startsWith('video/') ? '▶' : '▤'}<small>${f.type.startsWith('video/') ? '待保存后取封面' : '文件'}</small></div>`}
        <button type="button" class="rm" data-remove-pending="${i}" aria-label="移除">×</button>
        <figcaption>${esc(f.name)}</figcaption>
        <button type="button" class="cover-pick ${isCover ? 'on' : ''}" data-set-pending-cover="${i}">${isCover ? '当前封面' : '设为封面'}</button>
      </figure>`;
    }),
  ].join('');
  $('#existing-assets').innerHTML = html || '<p class="hint">还没有添加文件。点上面的方框选择图片或视频。</p>';
  hydrateCovers($('#existing-assets'));
}

const posterEdits = new Map();
function videoSourcesForEditor() {
  const record = state.editing;
  const saved = (record?.assetIds || []).map(assetOf).filter(a => a && a.mime.startsWith('video/'));
  return [
    ...saved.map(a => ({ key: `asset:${a.id}`, name: a.name, asset: a })),
    ...state.pendingFiles.map((f, i) => f.type.startsWith('video/') ? { key: `pending:${i}`, name: f.name, file: f } : null).filter(Boolean),
  ];
}
async function openPosterDialog(kind, key) {
  const list = videoSourcesForEditor();
  const target = list.find(x => x.key === key) || list[0];
  if (!target) { toast('没有可截取的视频', 2600, 'error'); return; }
  const blob = target.asset ? await getBlob(target.asset.id) : target.file;
  if (!blob) { toast('视频文件读不到', 2600, 'error'); return; }
  const url = URL.createObjectURL(blob);
  const dialog = document.createElement('dialog');
  dialog.className = 'sheet compact-sheet poster-sheet';
  dialog.innerHTML = `<div class="sheet-head"><div><p class="eyebrow">COVER</p><h2>取一帧当封面</h2></div><button class="icon-btn" data-close>×</button></div>
    <div class="sheet-body">
      <video id="poster-video" src="${url}" playsinline muted preload="metadata"></video>
      <input id="poster-time" type="range" min="0" max="0" step="0.1" value="0">
      <p class="hint" id="poster-time-label">— / —</p>
      <div class="compact-actions">
        <button class="ghost-btn" data-save-image="1">另存这一帧为图片</button>
        <button class="primary-btn" data-confirm="1">设为封面</button>
      </div>
    </div>`;
  document.body.appendChild(dialog);
  const video = dialog.querySelector('#poster-video');
  const range = dialog.querySelector('#poster-time');
  const label = dialog.querySelector('#poster-time-label');
  const fmt = t => `${t.toFixed(1)} 秒`;
  video.addEventListener('loadedmetadata', () => {
    range.max = String(Math.max(0.1, video.duration || 0));
    range.value = String(Math.min(1, (video.duration || 2) * 0.1));
    label.textContent = `${fmt(Number(range.value))} / ${fmt(video.duration || 0)}`;
    video.currentTime = Number(range.value);
  });
  range.addEventListener('input', () => {
    video.currentTime = Number(range.value);
    label.textContent = `${fmt(Number(range.value))} / ${fmt(video.duration || 0)}`;
  });
  const grab = () => new Promise(resolve => {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(960, video.videoWidth || 960);
      canvas.height = Math.max(1, Math.round(canvas.width * (video.videoHeight || 540) / (video.videoWidth || 960)));
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(resolve, 'image/jpeg', 0.85);
    } catch { resolve(null); }
  });
  dialog.addEventListener('click', async event => {
    if (event.target.closest('[data-close]')) { dialog.close(); return; }
    const asImage = event.target.closest('[data-save-image]');
    const asCover = event.target.closest('[data-confirm]');
    if (!asImage && !asCover) return;
    const frame = await grab();
    if (!frame) { toast('这一帧取不到，换个时间点', 3000, 'error'); return; }
    if (asCover) {
      posterEdits.set(target.key, frame);
      state.editing.coverAssetId = target.key.startsWith('asset:') ? target.key.slice(6) : state.editing.coverAssetId;
      if (target.key.startsWith('pending:')) state.pendingCoverIndex = Number(target.key.split(':')[1]);
      const meta = target.asset && state.assets.find(a => a.id === target.asset.id);
      if (meta) {
        await putBlob(`poster:${meta.id}`, frame);
        meta.hasThumb = true;
        await put('assets', meta);
        thumbUrls.delete(meta.id); fullUrls.delete(meta.id);
        state.editing.coverAssetId = meta.id;
        hydrateCovers();
      }
      renderEditorAssets();
      toast('封面已设置');
      dialog.close();
      return;
    }
    // 另存为图片：作为普通图片附件加入这条收藏
    const id = uid();
    const meta = normalizeAsset({ id, name: `封面-${(target.name || '视频').replace(/\.[^.]+$/, '')}.jpg`, mime: 'image/jpeg', size: frame.size, width: null, height: null, hasThumb: true, createdAt: now() });
    await putBlob(id, frame);
    await putBlob(`thumb:${id}`, frame);
    await put('assets', meta);
    state.assets.push(meta);
    state.editing.assetIds = [...(state.editing.assetIds || []), id];
    renderEditorAssets();
    toast('这一帧已存为图片');
    dialog.close();
  });
  dialog.addEventListener('close', () => setTimeout(() => { URL.revokeObjectURL(url); dialog.remove(); }, 120));
  dialog.showModal();
}

function openEditor(record = null) {
  state.editing = record ? structuredClone(record) : newRecord('image');
  state.pendingFiles = [];
  state.pendingCoverIndex = null;
  state.removedAssetIds = new Set();
  clearPendingPreview();
  const r = state.editing;
  const c = r.content || {};
  $('#editor-title').textContent = record ? '编辑收藏' : '新增收藏';
  $('#record-id').value = r.id;
  $('#title').value = r.title || '';
  $('#author').value = r.author || '';
  $('#source').value = r.source || '';
  $('#links').value = (r.links || []).join('\n');
  $('#category').value = r.categoryId || '';
  $('#tags').value = (r.tagIds || []).map(id => tagOf(id)?.name).filter(Boolean).join(', ');
  $('#tag-group').value = '';
  $('#note').value = r.note || '';
  $('#text-content').value = c.textContent || '';
  $('#series').value = c.series || '';
  $('#found-at').value = c.foundAt || '';
  $('#status').value = c.status || 'triage';
  $('#rating').value = String(c.rating || 0);
  $('#local-path').value = c.localPath || '';
  $('#image-count').value = c.imageCount ?? '';
  $('#video-count').value = c.videoCount ?? '';
  $('#subjects').value = (c.subjects || []).join(', ');
  setClipTimeParts(0, 8);
  // 模板栏目优先显示；未匹配的历史字段仍放在临时字段区，保持可查看和编辑。
  $('#template-fields').innerHTML = '';
  $('#custom-fields').innerHTML = '';
  renderTemplateFields(r, r.type);
  // 章节：重新打开时保持原来的章节结构
  state.chapters = (c.chapters || []).map(ch => ({ title: ch.title, text: ch.text }));
  state.chapterPick = new Set(state.chapters.map((_, i) => i));
  renderChapterList();
  if (state.chapters.length) $('#text-import-note').textContent = `已保存 ${state.chapters.length} 章`;
  // 视频保存方式：默认原样，重新选文件后再决定
  const fullRadio = document.querySelector('input[name="video-mode"][value="full"]');
  if (fullRadio) fullRadio.checked = true;
  $('#clip-from').value = '0';
  $('#clip-length').value = '8';
  $('#frame-count').value = '3';
  updateVideoModeFields();
  $(`input[name="type"][value="${r.type}"]`).checked = true;
  updateTypeFields();
  const more = $('.more-fields');
  if (more) more.open = true;
  applyEditorLayout();
  renderEditorAssets();
  $('#save-record').disabled = false;
  $('#save-record').textContent = '保存收藏';
  $('#editor-dialog').showModal();
}

async function makeThumb(file) {
  if (file.type.startsWith('image/') && 'createImageBitmap' in window) {
    let bitmap = null;
    try {
      bitmap = await createImageBitmap(file);
      const scale = Math.min(1, 640 / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.82));
      return { thumb: blob, width: bitmap.width, height: bitmap.height };
    } catch {
      return { thumb: null, width: null, height: null };
    } finally {
      bitmap?.close?.();
    }
  }
  if (file.type.startsWith('video/')) {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    try {
      const frame = await new Promise(resolve => {
        let settled = false;
        const finish = value => { if (!settled) { settled = true; resolve(value); } };
        video.onloadeddata = () => {
          try { video.currentTime = Math.min(1, Math.max(0, (video.duration || 2) * 0.1)); } catch { finish(null); }
        };
        video.onseeked = () => {
          try {
            const canvas = document.createElement('canvas');
            canvas.width = Math.min(640, video.videoWidth || 640);
            canvas.height = Math.max(1, Math.round(canvas.width * (video.videoHeight || 360) / (video.videoWidth || 640)));
            canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
            canvas.toBlob(finish, 'image/jpeg', 0.8);
          } catch { finish(null); }
        };
        video.onerror = () => finish(null);
        video.src = url;
        video.load();
        setTimeout(() => finish(null), 6000);
      });
      return { thumb: frame, width: video.videoWidth || null, height: video.videoHeight || null };
    } finally {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    }
  }
  return { thumb: null, width: null, height: null };
}

async function saveEditor(event) {
  event.preventDefault();
  const record = state.editing;
  if (!record) return;
  const title = $('#title').value.trim();
  if (!title) {
    toast('请先填写标题', 2600, 'error');
    $('#title').focus();
    return;
  }
  const duplicates = findDuplicates(record, title);
  if (duplicates.length) {
    const names = duplicates.map(r => `「${r.title}」`).join('、');
    if (!await askConfirm(`好像已经存过类似的：${names}。\n继续保存会多出一条，确定吗？`, '仍然保存')) return;
  }
  const saveBtn = $('#save-record');
  if (currentVideoMode() === 'clip') {
    syncClipTimeFields();
    if (clipTimeSeconds('end') <= clipTimeSeconds('start')) {
      toast('结束位置必须晚于开始位置', 3200, 'error');
      return;
    }
  }
  saveBtn.disabled = true;

  const type = $('input[name="type"]:checked').value;
  const content = {
    ...(record.content || {}),
    series: $('#series').value.trim(),
    foundAt: $('#found-at').value,
    status: $('#status').value,
    rating: Number($('#rating').value),
    localPath: $('#local-path').value.trim(),
    imageCount: $('#image-count').value === '' ? null : Number($('#image-count').value),
    videoCount: $('#video-count').value === '' ? null : Number($('#video-count').value),
    subjects: $('#subjects').value.split(/[,，]/).map(x => x.trim()).filter(Boolean),
    ...resolveTextPayload($('#text-content').value, state.chapters, state.chapterPick),
  };

  const tagNames = normalizeTagList($('#tags').value);
  const tagIds = [];
  for (const name of tagNames) {
    let tag = state.tags.find(t => t.name.toLowerCase() === name.toLowerCase());
    if (!tag) {
      tag = normalizeTag({ name, group: $('#tag-group').value.trim() || '未分组' });
      await put('tags', tag);
      state.tags.push(tag);
    }
    tagIds.push(tag.id);
  }

  record.title = title;
  record.type = type;
  record.author = $('#author').value.trim();
  record.source = $('#source').value.trim();
  record.links = $('#links').value.split(/\s+/).map(safeHttpUrl).filter(Boolean);
  record.categoryId = $('#category').value || null;
  record.tagIds = [...new Set(tagIds)];
  record.note = $('#note').value.trim();
  record.content = content;
  record.updatedAt = now();

  const added = [];
  const addedByIndex = new Map();
  const total = state.pendingFiles.length;
  const videoMode = currentVideoMode();
  try {
    for (let i = 0; i < total; i++) {
      const file = state.pendingFiles[i];
      const isVideo = (file.type || '').startsWith('video/');
      saveBtn.textContent = `保存中 ${i + 1}/${total}`;
      try {
        // 只留截图：视频本身不存，只存若干张图
        if (isVideo && videoMode === 'frames') {
          const count = Math.max(1, Math.min(24, Number($('#frame-count').value) || 3));
          saveBtn.textContent = `抽帧 ${i + 1}/${total}`;
          const frames = await grabFrames(file, { count });
          const ids = [];
          for (const frame of frames) {
            const frameId = uid();
            const frameName = `${file.name.replace(/\.[^.]+$/, '')}-${formatDuration(frame.time).replace(/:/g, '')}.jpg`;
            const meta = normalizeAsset({
              id: frameId, name: frameName, mime: 'image/jpeg', size: frame.blob.size,
              width: frame.width, height: frame.height, hasThumb: true, createdAt: now(),
            });
            await putBlob(frameId, frame.blob);
            await putBlob(`thumb:${frameId}`, frame.blob);
            await put('assets', meta);
            added.push(frameId);
            ids.push(frameId);
          }
          addedByIndex.set(i, ids);
          continue;
        }

        let blob = file;
        let name = file.name;
        let mime = file.type || 'application/octet-stream';
        let clipSeconds = null;
        if (isVideo && videoMode === 'clip') {
          const from = Math.max(0, Number($('#clip-from').value) || 0);
          const length = Math.max(1, Number($('#clip-length').value) || 8);
          const originalVideo = await probeVideo(file);
          if (originalVideo.duration && from + length > originalVideo.duration + 0.25) {
            throw new Error('结束位置超过原视频时长（' + formatDuration(originalVideo.duration) + '）');
          }
          saveBtn.textContent = '截取片段…';
          blob = await clipVideo(file, {
            start: from, end: from + length,
            onProgress: p => { saveBtn.textContent = `${p.phase} ${Math.round(p.done)}/${Math.round(p.total)}s`; },
          });
          name = `${file.name.replace(/\.[^.]+$/, '')}-${Math.round(from)}s起${Math.round(length)}秒.webm`;
          mime = 'video/webm';
          clipSeconds = length;
        }
        const id = uid();
        const probe = isVideo ? await probeVideo(blob) : { duration: null, width: null, height: null };
        const asFile = blob instanceof File ? blob : new File([blob], name, { type: mime });
        const { thumb, width, height } = await makeThumb(asFile);
        const meta = normalizeAsset({
          id, name, mime, size: blob.size,
          width: width || probe.width, height: height || probe.height,
          duration: probe.duration || clipSeconds,
          hasThumb: Boolean(thumb), createdAt: now(),
        });
        await putBlob(id, blob);
        const poster = posterEdits.get(`pending:${i}`);
        if (poster) { await putBlob(`poster:${id}`, poster); meta.hasThumb = true; }
        if (thumb && !poster) await putBlob(`thumb:${id}`, thumb);
        await put('assets', meta);
        state.assets.push(meta);
        added.push(id);
        addedByIndex.set(i, [id]);
      } catch (error) {
        console.warn(error);
        toast(`附件处理失败：${file.name}（${error.message}）`, 4200, 'error');
      }
    }

    const kept = (record.assetIds || []).filter(id => !state.removedAssetIds.has(id));
    record.assetIds = [...kept, ...added];
    if (state.pendingCoverIndex !== null && addedByIndex.get(state.pendingCoverIndex)?.length) {
      record.coverAssetId = addedByIndex.get(state.pendingCoverIndex)[0];
    } else if (!record.coverAssetId || state.removedAssetIds.has(record.coverAssetId) || !record.assetIds.includes(record.coverAssetId)) {
      record.coverAssetId = added.find(id => assetOf(id)?.mime.startsWith('image/'))
        || added[0] || record.assetIds[0] || null;
    }
    // 自定义字段与章节：固定表单之外的两个口子
    record.fields = readCustomFields();
    const newNames = record.fields.map(f => f.name).filter(name => !state.fieldNames.includes(name));
    if (newNames.length) {
      state.fieldNames.push(...newNames);
      await setMeta('fieldNames', state.fieldNames);
      renderFieldNames();
    }
    const previousDefinitions = JSON.stringify(state.fieldDefinitions);
    state.fieldDefinitions = migrateLegacyFieldDefinitions({
      definitions: state.fieldDefinitions,
      fieldNames: state.fieldNames,
      records: [record],
    });
    if (JSON.stringify(state.fieldDefinitions) !== previousDefinitions) {
      await setMeta('fieldDefinitions', state.fieldDefinitions);
      renderFieldDefinitions();
      renderFilterGroups();
    }
    await put('records', normalizeRecord(record));
  } catch (error) {
    console.error(error);
    toast(`保存失败：${error.message}`, 4000, 'error');
    saveBtn.disabled = false;
    saveBtn.textContent = '保存收藏';
    return;
  }

  $('#editor-dialog').close();
  // 移除的附件：仅在确认没有任何记录引用时清理，避免误删共享文件
  const removed = [...state.removedAssetIds];
  for (const id of removed) {
    const used = state.records.some(r => r.id !== record.id && !r.deletedAt && (r.assetIds || []).includes(id))
      || added.length && record.assetIds.includes(id);
    if (!used) {
      await removeMany('assets', [id]);
      await deleteBlobs([id]);
    }
  }
  saveBtn.disabled = false;
  saveBtn.textContent = '保存收藏';
  await refresh();
  toast('已保存');
}

function findDuplicates(record, title) {
  const live = state.records.filter(r => isLive(r) && r.id !== record.id);
  const normalized = title.trim().toLowerCase();
  const pendingNames = new Set(state.pendingFiles.map(f => `${f.name}:${f.size}`));
  return live.filter(r => {
    if ((r.title || '').trim().toLowerCase() === normalized) return true;
    const links = new Set((r.links || []));
    if ((record.links || []).some(l => links.has(l))) return true;
    return (r.assetIds || []).some(id => {
      const a = assetOf(id);
      return a && pendingNames.has(`${a.name}:${a.size}`);
    });
  }).slice(0, 3);
}


/* ---------- 阅读器与详情 ---------- */
const READER_PREFS_KEY = 'micang-reader-prefs';
const READER_DEFAULTS = { fontSize: 18, lineHeight: 1.85, background: 'paper' };
let readerPrefs = { ...READER_DEFAULTS };
let readerRecordId = null, readerChapterIndex = 0, readerPageIndex = 0, readerPages = [];

function paginateReaderText(text, limit = 12000) {
  const paragraphs = String(text || '').split(/\n{2,}/);
  const pages = [];
  let current = '';
  const push = () => { if (current.trim()) pages.push(current); current = ''; };
  for (const paragraph of paragraphs) {
    if (paragraph.length > limit) {
      push();
      for (let i = 0; i < paragraph.length; i += limit) pages.push(paragraph.slice(i, i + limit));
      continue;
    }
    const next = current ? current + '\n\n' + paragraph : paragraph;
    if (next.length > limit) { push(); current = paragraph; }
    else current = next;
  }
  push();
  return pages.length ? pages : [''];
}
function saveReaderPrefs() {
  try { localStorage.setItem(READER_PREFS_KEY, JSON.stringify(readerPrefs)); } catch {}
}
function openReader(record) {
  const chapters = record.content?.chapters || [];
  if (!chapters.length && !record.content?.textContent) return;
  try { readerPrefs = { ...READER_DEFAULTS, ...JSON.parse(localStorage.getItem(READER_PREFS_KEY) || '{}') }; } catch { readerPrefs = { ...READER_DEFAULTS }; }
  readerRecordId = record.id; readerChapterIndex = 0; readerPageIndex = 0;
  renderReader();
  $('#reader-dialog').showModal();
}
function renderReader() {
  const record = state.records.find(item => item.id === readerRecordId);
  if (!record) return;
  const chapters = record.content?.chapters?.length ? record.content.chapters : [{ title: '正文', text: record.content?.textContent || '' }];
  readerChapterIndex = Math.max(0, Math.min(readerChapterIndex, chapters.length - 1));
  const chapter = chapters[readerChapterIndex];
  readerPages = paginateReaderText(chapter.text);
  readerPageIndex = Math.max(0, Math.min(readerPageIndex, readerPages.length - 1));
  const toc = chapters.length > 1 ? '<aside class="reader-toc"><b>目录 · ' + chapters.length + ' 章</b>' +
    chapters.map((item, i) => '<button type="button" data-reader-chapter="' + i + '" class="' + (i === readerChapterIndex ? 'active' : '') + '">' + (i + 1) + '. ' + esc(item.title) + '</button>').join('') + '</aside>' : '';
  const content = '<div class="reader-shell">' +
    '<header class="reader-header"><div><p class="eyebrow">READING</p><h2>' + esc(record.title) + '</h2></div><button class="icon-btn" data-reader-close aria-label="关闭阅读器">×</button></header>' +
    '<div class="reader-toolbar"><button type="button" data-reader-font="-1">A−</button><input type="range" min="14" max="28" step="1" data-reader-font-size value="' + readerPrefs.fontSize + '" aria-label="字号"><button type="button" data-reader-font="1">A＋</button>' +
    '<label>行距 <input type="range" min="1.4" max="2.2" step="0.05" data-reader-line value="' + readerPrefs.lineHeight + '"></label>' +
    '<select data-reader-background aria-label="阅读背景"><option value="paper"' + (readerPrefs.background === 'paper' ? ' selected' : '') + '>纸白</option><option value="sepia"' + (readerPrefs.background === 'sepia' ? ' selected' : '') + '>护眼暖色</option><option value="dark"' + (readerPrefs.background === 'dark' ? ' selected' : '') + '>深色</option></select></div>' +
    '<div class="reader-main' + (chapters.length > 1 ? '' : ' no-toc') + '">' + toc + '<article class="reader-page" data-reader-bg="' + esc(readerPrefs.background) + '"><h3>' + esc(chapter.title) + '</h3><div class="reader-text" style="font-size:' + readerPrefs.fontSize + 'px;line-height:' + readerPrefs.lineHeight + '">' + esc(readerPages[readerPageIndex]) + '</div></article></div>' +
    '<footer class="reader-footer"><button type="button" data-reader-prev>上一页</button><span>第 ' + (readerPageIndex + 1) + ' / ' + readerPages.length + ' 页 · 第 ' + (readerChapterIndex + 1) + ' / ' + chapters.length + ' 章</span><button type="button" data-reader-next>下一页</button></footer></div>';
  $('#reader-content').innerHTML = content;
}
function moveReaderPage(direction) {
  const record = state.records.find(item => item.id === readerRecordId);
  if (!record) return;
  const chapters = record.content?.chapters?.length ? record.content.chapters : [{ title: '正文', text: record.content?.textContent || '' }];
  if (direction > 0 && readerPageIndex < readerPages.length - 1) readerPageIndex += 1;
  else if (direction < 0 && readerPageIndex > 0) readerPageIndex -= 1;
  else if (direction > 0 && readerChapterIndex < chapters.length - 1) { readerChapterIndex += 1; readerPageIndex = 0; }
  else if (direction < 0 && readerChapterIndex > 0) { readerChapterIndex -= 1; readerPageIndex = Number.MAX_SAFE_INTEGER; }
  else return;
  renderReader();
}
let viewerItems = [];
let viewerIndex = 0;
let viewerScale = 1;
let detailRecordId = null;

function openDetail(id) {
  const record = state.records.find(r => r.id === id);
  if (!record) return;
  detailRecordId = id;
  const c = record.content || {};
  const assets = record.assetIds.map(assetOf).filter(Boolean);
  const tags = record.tagIds.map(tagOf).filter(Boolean);
  const cover = assetOf(record.coverAssetId) || assets[0];
  const images = assets.filter(a => a.mime.startsWith('image/'));
  const videos = assets.filter(a => a.mime.startsWith('video/'));

  const rows = [
    ['类型', esc(TYPES[record.type].label)],
    ['分类', esc(categoryPath(catOf(record.categoryId)) || '未分类')],
    ['作者', esc(record.author || '—')],
    ['来源', esc(record.source || '—')],
    ['作品 / IP', esc(c.series || '—')],
    ['状态', esc(STATUS.find(x => x[0] === c.status)?.[1] || '仅记录')],
    ['评分', c.rating ? '★'.repeat(c.rating) : '不评'],
    ['本地位置', esc(c.localPath || '—')],
    ['原始数量', `图片 ${c.imageCount ?? '—'} · 视频 ${c.videoCount ?? '—'}`],
    ['附件', `${assets.length} 个（图片 ${images.length} / 视频 ${assets.filter(a => a.mime.startsWith('video/')).length}）`],
    ...(videos.length ? [['视频信息', videos.map(a => `${esc(a.name)} · ${esc(formatSize(a.size))}${a.duration ? ` · ${esc(formatDuration(a.duration))}` : ''}${a.width ? ` · ${a.width}×${a.height}` : ''}`).join('<br>')]] : []),
    ['角色 / 出演者', esc((c.subjects || []).join('、') || '—')],
    ...(record.fields || []).filter(f => f.name).map(f => [esc(f.name), esc(f.value)]),
  ];

  $('#detail-content').innerHTML = `
    <div class="sheet-head">
      <div><p class="eyebrow">COLLECTION DETAIL</p><h2>${esc(record.title)}</h2></div>
      <button class="icon-btn close-detail" aria-label="关闭">×</button>
    </div>
    ${cover ? `<button class="detail-cover" data-open-viewer="${Math.max(0, images.findIndex(a => a.id === cover.id))}"><img data-cover="${esc(cover.id)}" alt=""></button>` : ''}
    <div class="detail-body">
      <div class="detail-actions">
        <button class="secondary-btn" data-detail-action="copy">复制信息</button>
        <button class="secondary-btn" data-detail-action="edit">编辑</button>
        <button class="secondary-btn" data-detail-action="export">导出本条</button>
        ${assets.length ? '<button class="secondary-btn" data-detail-action="download-all">下载全部附件</button>' : ''}
        <button class="danger-btn" data-detail-action="delete">移入回收站</button>
      </div>
      <div class="detail-fields">
        ${rows.map(([label, value]) => `<p><b>${label}：</b>${value}</p>`).join('')}
        ${record.links.map(url => url.length > 42
          ? `<details class="long-link"><summary><b>网址：</b>${esc(shortUrl(url))}</summary><p><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a></p></details>`
          : `<p><b>网址：</b><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a></p>`).join('')}
      </div>
      ${tags.length ? `<div class="detail-tags">${tags.map(t => `<span>${esc(t.name)}</span>`).join('')}</div>` : ''}
      ${record.note ? `<p class="detail-note">${esc(record.note)}</p>` : ''}
      ${(c.chapters || []).length || c.textContent ? '<section class="detail-reader-preview"><b>' + ((c.chapters || []).length ? '文本目录 · ' + c.chapters.length + ' 章' : '文本正文') + '</b><p>' + esc((((c.chapters || [])[0]?.text || c.textContent || '').slice(0, 180))) + '…</p><button class="small-btn" data-detail-action="read">进入阅读器</button></section>' : ''}
      ${assets.length ? `<h3 class="detail-section-title">附件</h3>
        <div class="detail-assets">${assets.map(a => a.mime.startsWith('image/')
          ? `<div class="detail-asset"><button class="asset-open" data-view-asset="${esc(a.id)}"><img data-cover="${esc(a.id)}" alt=""></button></div>`
          : `<div class="detail-asset" data-video-asset="${esc(a.id)}"><div class="file-placeholder" style="width:100%;height:100%;display:grid;place-items:center;font-size:26px;color:var(--ink-3)">▶</div><div class="asset-tools"><button data-play-asset="${esc(a.id)}">播放</button><button data-download-asset="${esc(a.id)}">下载</button></div></div>`).join('')}
        </div>` : ''}
      ${assets.length ? `<div class="data-actions"><button class="ghost-btn" data-detail-action="share">${shareSupport() === 'share' ? '分享附件…' : shareSupport() === 'folder' ? '保存到文件夹…' : '下载附件包…'}</button></div>` : ''}
      <p class="hint" style="margin-top:12px">创建于 ${dateLabel(record.createdAt)} · 最后修改 ${dateLabel(record.updatedAt)}</p>
    </div>`;
  $('#detail-dialog').showModal();
  hydrateCovers($('#detail-content'));
}

async function copyRecord(record) {
  const c = record.content || {};
  const text = [
    record.title, `类型：${TYPES[record.type].label}`, `作者：${record.author}`, `来源：${record.source}`,
    `分类：${categoryPath(catOf(record.categoryId))}`, `作品/IP：${c.series || ''}`,
    `状态：${STATUS.find(x => x[0] === c.status)?.[1] || ''}`, `评分：${c.rating || 0}`,
    `本地位置：${c.localPath || ''}`, `网址：${(record.links || []).join(' ')}`, `备注：${record.note || ''}`,
  ].filter(Boolean).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    toast('信息已复制');
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
    toast('信息已复制');
  }
}

function showViewer(index) {
  if (!detailRecordId) return;
  const record = state.records.find(r => r.id === detailRecordId);
  viewerItems = (record?.assetIds || []).map(assetOf).filter(a => a?.mime.startsWith('image/'));
  if (!viewerItems.length) return;
  viewerIndex = Math.max(0, Math.min(index, viewerItems.length - 1));
  viewerScale = 1;
  paintViewer();
  if (!$('#viewer-dialog').open) $('#viewer-dialog').showModal();
}
async function paintViewer() {
  const item = viewerItems[viewerIndex];
  if (!item) return;
  const url = await assetUrl(item.id, true);
  $('#viewer-image').src = url;
  $('#viewer-image').style.transform = `scale(${viewerScale})`;
  $('#viewer-counter').textContent = `${viewerIndex + 1} / ${viewerItems.length}`;
}

async function exportOneRecord(record) {
  toast('正在打包本条记录…', 4000);
  try {
    const result = await exportRecords([record.id]);
    await deliverExport([result], `已生成：${formatSize(result.size)}`);
  } catch (error) {
    toast(`导出失败：${error.message}`, 5000, 'error');
  }
}

/* ---------- 回收站 ---------- */
function openTrash() {
  const list = state.records.filter(r => r.deletedAt);
  $('#simple-content').innerHTML = `<h3>回收站（${list.length}）</h3>
    <p>恢复会把收藏放回资料库；彻底删除记录不会自动删除可能被其他记录引用的附件。</p>
    ${list.map(r => `<div class="trash-item"><b>${esc(r.title)}</b><span><button data-restore="${esc(r.id)}">恢复</button><button data-purge="${esc(r.id)}">彻底删除</button></span></div>`).join('') || '<p class="hint">回收站是空的。</p>'}
    <div class="compact-actions"><button id="purge-trash" class="danger-btn">清空回收站</button><button id="close-simple" class="secondary-btn">关闭</button></div>`;
  $('#simple-dialog').showModal();
}

/* ---------- 分类 / 标签 ---------- */
function dialogForm({ title, description = '', fields, submitText = '保存' }) {
  return new Promise(resolve => {
    const dialog = $('#simple-dialog');
    $('#simple-content').innerHTML = `<h3>${esc(title)}</h3>${description ? `<p>${esc(description)}</p>` : ''}
      <form id="mini-form">
        ${fields.map(field => `<label class="field"><span>${esc(field.label)}</span>${field.type === 'select'
          ? `<select name="${esc(field.name)}">${field.options.map(o => `<option value="${esc(o[0])}" ${String(o[0]) === String(field.value ?? '') ? 'selected' : ''}>${esc(o[1])}</option>`).join('')}</select>`
          : `<input name="${esc(field.name)}" value="${esc(field.value ?? '')}" placeholder="${esc(field.placeholder || '')}" ${field.required ? 'required' : ''} autocomplete="off"${field.datalist ? ` list="${esc(field.name)}-options"` : ''}>${field.datalist ? `<datalist id="${esc(field.name)}-options">${field.datalist.map(v => `<option value="${esc(v)}"></option>`).join('')}</datalist>` : ''}`}</label>`).join('')}
        <div class="compact-actions"><button type="button" class="secondary-btn" id="mini-cancel">取消</button><button type="submit" class="primary-btn">${esc(submitText)}</button></div>
      </form>`;
    const close = value => {
      dialog.close();
      dialog.onclose = null;
      resolve(value);
    };
    $('#mini-cancel').onclick = () => close(null);
    dialog.onclose = () => resolve(null);
    $('#mini-form').onsubmit = event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(event.target).entries());
      close(values);
    };
    dialog.showModal();
  });
}

async function addCategory(parentId = null, id = null) {
  if (parentId && !catOf(parentId)) { toast('上级分类不存在'); return; }
  const old = id ? catOf(id) : null;
  const values = await dialogForm({
    title: old ? '编辑分类' : parentId ? '添加子分类' : '添加分类',
    description: parentId ? `归属在「${catOf(parentId)?.name}」下` : '',
    fields: [{ name: 'name', label: '分类名称', value: old?.name || '', required: true, placeholder: '例如：摄影、汉服、参考素材' }],
  });
  if (!values?.name?.trim()) return;
  const name = values.name.trim();
  const parent = old ? old.parentId : parentId;
  if (state.categories.some(c => c.name === name && c.parentId === parent && c.id !== id)) {
    toast('同一级目录中已有同名分类', 3000, 'error');
    return;
  }
  const category = old ? { ...old, name, updatedAt: now() } : normalizeCategory({ name, parentId: parent });
  await put('categories', category);
  await refresh();
  toast('分类已保存');
}

async function deleteCategory(id) {
  const category = catOf(id);
  if (!category) return;
  const children = state.categories.filter(c => c.parentId === id);
  if (children.length) {
    if (!await askConfirm(`删除分类「${category.name}」？\n${children.length} 个下一级分类会上移一层，子分类里的收藏会保留；直接属于「${category.name}」的收藏会变为未分类。`)) return;
    for (const child of children) {
      await put('categories', { ...child, parentId: null, updatedAt: now() });
    }
  } else if (!await askConfirm(`删除分类「${category.name}」？关联收藏会变为未分类。`)) return;
  const affected = state.records.filter(r => r.categoryId === id).map(r => ({ ...r, categoryId: null, updatedAt: now() }));
  if (affected.length) await putMany('records', affected);
  await remove('categories', id);
  if (state.category === id) state.category = '';
  await refresh();
  toast('分类已删除');
}

function renderTagGroupOptions() {
  const list = $('#tag-group-options');
  if (list) list.innerHTML = tagGroupPaths().map(path => `<option value="${esc(path)}"></option>`).join('');
}

function tagGroupPaths() {
  const set = new Set(state.tagGroups);
  for (const tag of state.tags) for (const path of groupAncestors(tag.group || '未分组')) set.add(path);
  return [...set].filter(Boolean).sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
}

async function addTagGroup(parentPath = '') {
  const values = await dialogForm({
    title: parentPath ? '添加子分组' : '添加标签分组',
    description: parentPath ? `归属在「${parentPath}」下，可以继续往下分层` : '分组可以多层，像文件夹一样；标签本身放在最里面一层。',
    fields: [{ name: 'name', label: '分组名称', required: true, placeholder: '例如：风格、来源、朝代' }],
  });
  if (!values?.name?.trim()) return;
  const name = values.name.trim().replace(/\s*\/\s*/g, '·');
  const path = parentPath ? `${parentPath} / ${name}` : name;
  if (tagGroupPaths().includes(path)) { toast('这个分组已经存在'); return; }
  state.tagGroups.push(path);
  await setMeta('tagGroups', state.tagGroups);
  await refresh();
  toast(`已添加分组「${path}」`);
}

async function renameTagGroup(path) {
  const parts = groupParts(path);
  const parent = parts.slice(0, -1).join(' / ');
  const values = await dialogForm({
    title: '重命名分组',
    description: `「${path}」下的子分组和标签会一起改名。`,
    fields: [{ name: 'name', label: '新名称', value: parts.slice(-1)[0], required: true }],
  });
  if (!values?.name?.trim()) return;
  const newPath = parent ? `${parent} / ${values.name.trim()}` : values.name.trim();
  if (newPath === path) return;
  const affected = state.tags.filter(t => (t.group || '未分组') === path || (t.group || '').startsWith(`${path} / `));
  for (const tag of affected) {
    const group = (tag.group || '') === path ? newPath : `${newPath}${tag.group.slice(path.length)}`;
    await put('tags', { ...tag, group, updatedAt: now() });
  }
  state.tagGroups = tagGroupPaths().map(g => (g === path || g.startsWith(`${path} / `)) ? `${newPath}${g.slice(path.length)}` : g);
  await setMeta('tagGroups', state.tagGroups);
  await refresh();
  toast('分组已改名');
}

async function deleteTagGroup(path) {
  const parts = groupParts(path);
  const parent = parts.slice(0, -1).join(' / ');
  const tags = state.tags.filter(t => (t.group || '未分组') === path || (t.group || '').startsWith(`${path} / `));
  if (!await askConfirm(`删除分组「${path}」？\n下面 ${tags.length} 个标签会移到「${parent || '未分组'}」，收藏不受影响。`)) return;
  for (const tag of tags) {
    const group = parent || '未分组';
    await put('tags', { ...tag, group, updatedAt: now() });
  }
  state.tagGroups = tagGroupPaths().filter(g => g !== path && !g.startsWith(`${path} / `));
  await setMeta('tagGroups', state.tagGroups);
  await refresh();
  toast('分组已删除');
}

async function addTag(id = null, presetGroup = '') {
  const old = id ? tagOf(id) : null;
  const values = await dialogForm({
    title: old ? '编辑标签' : '添加标签',
    fields: [
      { name: 'name', label: '标签名称', value: old?.name || '', required: true, placeholder: '例如：汉服' },
      { name: 'group', label: '分组（可空，支持多层）', value: old ? (old.group === '未分组' ? '' : old.group || '') : presetGroup, placeholder: '例如：风格 / 传统 / 汉服', datalist: tagGroupPaths() },
    ],
  });
  if (!values?.name?.trim()) return;
  const name = values.name.trim();
  if (state.tags.some(t => t.name.toLowerCase() === name.toLowerCase() && t.id !== id)) {
    toast('同名标签已存在，可以直接复用', 3000, 'error');
    return;
  }
  const tag = old
    ? { ...old, name, group: values.group.trim() || '未分组', updatedAt: now() }
    : normalizeTag({ name, group: values.group.trim() || '未分组' });
  await put('tags', tag);
  await refresh();
  toast('标签已保存');
}

async function deleteTag(id) {
  const tag = tagOf(id);
  if (!tag || !await askConfirm(`删除标签「${tag.name}」？收藏本身不会被删除。`)) return;
  const affected = state.records.filter(r => r.tagIds.includes(id)).map(r => ({ ...r, tagIds: r.tagIds.filter(x => x !== id), updatedAt: now() }));
  if (affected.length) await putMany('records', affected);
  await remove('tags', id);
  state.activeTags.delete(id);
  await refresh();
  toast('标签已删除');
}

/* ---------- 批量 ---------- */
async function softDelete(ids) {
  const list = ids.map(id => state.records.find(r => r.id === id)).filter(Boolean);
  if (!list.length) return;
  if (!await askConfirm(`将 ${list.length} 条收藏移入回收站？`)) return;
  for (const record of list) {
    record.deletedAt = now();
    record.updatedAt = now();
    await put('records', record);
  }
  state.selected.clear();
  state.selecting = false;
  await refresh();
  toast('已移入回收站');
}

async function bulkSetCategory() {
  if (!state.selected.size) return;
  const options = [['', '未分类'], ...state.categories.map(c => [c.id, categoryPath(c)])];
  const values = await dialogForm({
    title: `修改 ${state.selected.size} 条的分类`,
    fields: [{ name: 'categoryId', label: '目标分类', type: 'select', options, value: '' }],
  });
  if (!values) return;
  const affected = [];
  for (const id of state.selected) {
    const record = state.records.find(r => r.id === id);
    if (!record) continue;
    affected.push({ ...record, categoryId: values.categoryId || null, updatedAt: now() });
  }
  await putMany('records', affected);
  state.selecting = false;
  state.selected.clear();
  await refresh();
  toast('分类已批量修改');
}

async function bulkSetStatus() {
  if (!state.selected.size) return;
  const values = await dialogForm({
    title: `修改 ${state.selected.size} 条的状态`,
    fields: [{ name: 'status', label: '目标状态', type: 'select', options: STATUS, value: 'triage' }],
  });
  if (!values) return;
  const affected = [];
  for (const id of state.selected) {
    const record = state.records.find(r => r.id === id);
    if (!record) continue;
    affected.push({ ...record, content: { ...record.content, status: values.status }, updatedAt: now() });
  }
  await putMany('records', affected);
  state.selecting = false;
  state.selected.clear();
  await refresh();
  toast('状态已批量修改');
}

/* ---------- 导出 ---------- */
function selectionAssetsBytes(ids) {
  const selected = state.records.filter(r => ids.includes(r.id));
  const assetIds = new Set(selected.flatMap(r => r.assetIds || []));
  return state.assets.filter(a => assetIds.has(a.id)).reduce((s, a) => s + (a.size || 0), 0);
}
function allAssetsBytes() {
  const used = new Set(state.records.filter(isLive).flatMap(r => r.assetIds || []));
  return state.assets.filter(a => used.has(a.id)).reduce((s, a) => s + (a.size || 0), 0);
}

function openExportDialog(mode = 'full') {
  state.exportParts = [];
  state.exportMode = mode;
  $('#export-options').classList.remove('hidden');
  $('#export-progress').classList.add('hidden');
  $('#export-result').classList.add('hidden');
  $('#start-export').classList.remove('hidden');
  $('#start-export').disabled = false;
  $('#start-export').textContent = '开始导出';
  const radio = $(`input[name="export-mode"][value="${mode}"]`);
  if (radio) radio.checked = true;
  updateExportEstimate();
  $('#export-dialog').showModal();
}

function updateExportEstimate() {
  const mode = $('input[name="export-mode"]:checked')?.value || 'full';
  state.exportMode = mode;
  $('#part-size-field').classList.toggle('hidden', mode !== 'split');
  const selectionCount = state.selected.size;
  const note = $('#selection-note');
  note.textContent = selectionCount ? `当前已选 ${selectionCount} 条，会打包成一个 ZIP` : '先到资料库进入选择模式，勾选要导出的条目';
  const bytes = mode === 'selection' ? selectionAssetsBytes([...state.selected]) : allAssetsBytes();
  const text = mode === 'json'
    ? '只包含记录、分类、标签和附件信息，不包含图片视频，体积通常只有几百 KB。'
    : `附件合计约 ${formatSize(bytes)}${mode === 'split' ? '，会按每卷上限自动切分。' : '。'}`;
  $('#export-estimate').textContent = text;
  $('#start-export').disabled = mode === 'selection' && !selectionCount;
}

async function startExport() {
  const mode = state.exportMode;
  if (mode === 'selection' && !state.selected.size) { toast('请先选择要导出的记录', 3000, 'error'); return; }
  const startBtn = $('#start-export');
  startBtn.disabled = true;
  startBtn.textContent = '导出中…';
  $('#export-options').classList.add('hidden');
  $('#part-size-field').classList.add('hidden');
  $('#export-progress').classList.remove('hidden');
  const bar = $('#export-progress-bar');
  const text = $('#export-progress-text');
  const onProgress = p => {
    const percent = p.total ? Math.round((p.done / p.total) * 100) : (p.bytes && p.totalBytes ? Math.round((p.bytes / p.totalBytes) * 100) : 0);
    bar.style.width = `${Math.min(100, percent)}%`;
    text.textContent = `${p.phase || '处理中'}${p.total ? ` · ${p.done}/${p.total}` : ''}${p.totalBytes ? ` · ${formatSize(p.bytes || 0)} / ${formatSize(p.totalBytes)}` : ''}`;
  };
  try {
    let parts;
    if (mode === 'json') {
      const result = await exportJson();
      parts = [result];
    } else if (mode === 'selection') {
      const result = await exportRecords([...state.selected]);
      parts = [result];
    } else {
      const partSize = Number($('#part-size').value) || PART_SIZES[1][0];
      const result = await exportBackup({ partSize, onProgress });
      parts = result.parts;
    }
    state.exportParts = parts;
    bar.style.width = '100%';
    text.textContent = '导出完成';
    await new Promise(r => setTimeout(r, 250));
    $('#export-progress').classList.add('hidden');
    renderExportResult(parts);
    updateBackupHint();
    if (mode === 'selection') {
      state.selected.clear();
      state.selecting = false;
      renderLibrary();
    }
  } catch (error) {
    console.error(error);
    $('#export-progress').classList.add('hidden');
    $('#export-options').classList.remove('hidden');
    startBtn.disabled = false;
    startBtn.textContent = '开始导出';
    toast(`导出失败：${error.message}`, 6000, 'error');
  }
}

function renderExportResult(parts) {
  const result = $('#export-result');
  result.classList.remove('hidden');
  $('#start-export').classList.add('hidden');
  const canShare = canShareFiles();
  state.exportShareFiles = canShare ? prepareShareFiles(parts) : [];
  const support = shareSupport();
  result.innerHTML = `<h3>导出完成</h3>
    <p>共 ${parts.length} 个文件，合计 ${formatSize(parts.reduce((s, p) => s + p.size, 0))}。请保存到其他位置，不要只留在浏览器里。</p>
    ${parts.map((p, i) => `<div class="file-row"><b>${esc(p.name)}</b><small>${formatSize(p.size)}</small><button class="ghost-btn" data-save-part="${i}">保存</button></div>`).join('')}
    <div class="result-actions">
      ${parts.length > 1 ? '<button class="primary-btn compact" id="save-all-parts">保存全部</button>' : '<button class="primary-btn compact" id="save-all-parts">保存文件</button>'}
      ${canShare ? '<button class="secondary-btn" id="share-parts">分享到其他应用 / 网盘</button>' : support === 'folder' ? '<button class="secondary-btn" id="share-folder">保存到文件夹…</button>' : ''}
    </div>
    <p class="hint" style="margin-top:8px">${canShare ? '点「分享」会打开系统分享面板，可以直接选微信、网盘或邮件。桌面浏览器有时只在安装对应应用后才会出现面板。' : '这个浏览器不提供文件分享面板（桌面 Chrome / Edge 常见）。可以保存文件后从文件管理器分享，或换手机浏览器打开同一页面导出。'}</p>`;
}

async function deliverExport(parts, message) {
  if (parts.length === 1) {
    const saved = await saveBlob(parts[0].blob, parts[0].name);
    if (!saved) downloadBlob(parts[0].blob, parts[0].name);
  } else {
    for (let i = 0; i < parts.length; i++) {
      downloadBlob(parts[i].blob, parts[i].name);
      await new Promise(r => setTimeout(r, 500));
    }
  }
  toast(message || '已导出');
}

/* ---------- 导入 ---------- */
function confirmDialog({ title, html, confirmText = '确认', danger = false }) {
  return new Promise(resolve => {
    const dialog = $('#simple-dialog');
    $('#simple-content').innerHTML = `<h3>${esc(title)}</h3>${html}
      <div class="compact-actions">
        <button class="secondary-btn" id="confirm-cancel">取消</button>
        <button class="${danger ? 'danger-btn' : 'primary-btn'}" id="confirm-ok">${esc(confirmText)}</button>
      </div>`;
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.onclose = null;
      resolve(value);
    };
    $('#confirm-cancel').onclick = () => finish(false);
    $('#confirm-ok').onclick = () => finish(true);
    dialog.onclose = () => { if (!settled) { settled = true; resolve(false); } };
    dialog.showModal();
  });
}

function importDiagLines(extra = {}) {
  const lines = [
    `米仓导入诊断`,
    `时间：${new Date().toLocaleString('zh-CN')}`,
    `程序版本：${APP_VERSION} · 数据格式 v${FORMAT_VERSION}`,
    `浏览器：${navigator.userAgent}`,
    `页面：${location.href}`,
    `存储：${extra.quota ? `已用 ${formatSize(extra.usage || 0)} / 上限 ${formatSize(extra.quota)}` : '未知'}`,
    `文件：${(extra.files || []).map(f => `${f.name}（${formatSize(f.size)}）`).join('、') || '无'}`,
    `阶段：${extra.stage || '未知'}`,
    `结果：${extra.ok ? '成功' : '失败'}`,
  ];
  if (extra.error) lines.push(`错误：${extra.error}`);
  for (const step of extra.steps || []) lines.push(`- ${step}`);
  return lines.join('\n');
}

// 统一的「诊断结果」面板：复制 / 分享成文件 / 存到文件夹 / 下载，四条路都留着。
// 安卓上「下载」常常落到 content://media，用户找不到也不好分享，所以分享必须单独给。
function diagnosticActions(text, filename) {
  const shareable = canShareFiles();
  return `<span class="diag-actions">
    <button type="button" class="small-btn" data-diag="copy">复制全文</button>
    ${shareable ? '<button type="button" class="small-btn" data-diag="share">分享成文件</button>' : ''}
    <button type="button" class="small-btn" data-diag="folder">存到文件夹</button>
    <button type="button" class="small-btn" data-diag="download">下载 .txt</button>
  </span>`;
}

function bindDiagnosticActions(root, text, filename) {
  root.querySelectorAll('[data-diag]').forEach(btn => {
    btn.onclick = async () => {
      const kind = btn.dataset.diag;
      if (kind === 'copy') {
        try { await navigator.clipboard.writeText(text); toast('已复制全文'); }
        catch { toast('复制不了，长按上面的文字手动复制', 4000, 'error'); }
        return;
      }
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      if (kind === 'share') {
        const files = prepareShareFiles([{ name: filename, blob: new File([text], filename, { type: 'text/plain;charset=utf-8' }) }]);
        const done = await sharePreparedFiles(files, '米仓诊断');
        if (!done) toast('这个浏览器不支持分享文件，可以试试「存到文件夹」', 4000, 'error');
        return;
      }
      if (kind === 'folder') {
        const saved = await saveBlobsToFolder([{ name: filename, blob }], { folderName: '米仓诊断' });
        if (saved === true) toast('已保存到所选文件夹');
        else if (saved !== 'cancelled') { downloadBlob(blob, filename); toast('这个浏览器不支持选文件夹，已改为下载', 4000); }
        return;
      }
      downloadBlob(blob, filename);
      toast('已下载；找不到的话用「分享成文件」或「存到文件夹」', 4500);
    };
  });
}

function showImportReport(text, { ok = false } = {}) {
  const box = $('#import-report');
  if (!box) return;
  const filename = `米仓导入诊断-${today()}.txt`;
  box.classList.remove('hidden');
  box.innerHTML = `<div class="report-head"><b>${ok ? '导入报告' : '导入没有成功，先看这里'}</b>
      ${diagnosticActions(text, filename)}</div>
    <pre id="import-report-text"></pre>`;
  $('#import-report-text').textContent = text;
  bindDiagnosticActions(box, text, filename);
}

async function handleImport(files) {
  const message = $('#import-message');
  const steps = [];
  const diag = { files: files.map(f => ({ name: f.name, size: f.size })), steps };
  message.className = 'inline-message';
  message.textContent = `正在读取 ${files.length} 个文件…`;
  const note = text => { steps.push(text); message.textContent = text; };
  try {
    // 让浏览器把这块空间当成「持久」的，安卓上能少被清理。
    try { await navigator.storage?.persist?.(); } catch { /* 不支持就算了 */ }

    const estimate = await storageEstimate();
    diag.quota = estimate?.quota; diag.usage = estimate?.usage;
    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    if (estimate?.quota && estimate.quota - (estimate.usage || 0) < totalBytes * 1.05) {
      throw Object.assign(new Error(`浏览器可用空间不够：这个包 ${formatSize(totalBytes)}，当前只剩 ${formatSize(Math.max(0, estimate.quota - (estimate.usage || 0)))}。请先清空回收站/删掉不用的视频，或勾选「只导入数据」。`), { stage: '准备' });
    }

    const skipAssets = Boolean($('#import-skip-assets')?.checked);
    const mode = ['overwrite', 'replace'].includes($('#import-mode')?.value) ? $('#import-mode').value : 'merge';
    diag.stage = '读取与校验';
    const prepared = await prepareImport(files, {
      verify: true,
      skipAssets,
      mode,
      onProgress: p => {
        const text = `${p.phase || '校验中'}${p.total ? ` · ${p.done}/${p.total}` : ''}`;
        message.textContent = text;
        if (steps[steps.length - 1] !== text) steps.push(text);
      },
    });

    const counts = prepared.report.counts;
    const added = prepared.report.skipped || 0;
    const updated = prepared.report.updated || 0;
    const notes = [...(prepared.report.notes || []), ...(prepared.report.conflicts || [])];
    const modeTitle = mode === 'replace' ? '确认整库恢复' : mode === 'overwrite' ? '确认覆盖同 ID' : '确认导入';
    const modeHint = mode === 'replace'
      ? '整库恢复会先用当前数据拍一份快照，然后清空并写入备份内容；中途失败会自动倒回快照。'
      : mode === 'overwrite' ? '覆盖同 ID：本地与备份同 ID 的记录、分类、标签、附件用备份版本替换，本地独有的内容保留。'
      : '合并模式不会覆盖已有内容，ID 冲突会另存为新记录。';
    const ok = await confirmDialog({
      title: modeTitle,
      html: `<p>将写入 ${counts.records} 条记录、${counts.assets} 个附件、${counts.categories} 个分类、${counts.tags} 个标签。</p>
        ${mode !== 'replace' && updated ? `<p class="hint">其中 ${updated} 项会覆盖本地同 ID 的旧数据。</p>` : ''}
        ${added ? `<p class="hint">${added} 项和本地完全一样，会自动跳过。</p>` : ''}
        ${notes.length ? `<p class="hint">${notes.slice(0, 6).map(esc).join('<br>')}${notes.length > 6 ? `<br>…还有 ${notes.length - 6} 条提示` : ''}</p>` : ''}
        <p class="hint">${modeHint}</p>`,
      confirmText: mode === 'replace' ? '拍快照并替换' : '开始导入',
      danger: mode === 'replace',
    });
    if (!ok) {
      note('已取消导入。');
      return;
    }
    diag.stage = '写入本地数据库';
    note('正在写入…');
    await commitPreparedImport(prepared);
    await refresh();
    message.className = 'inline-message ok';
    message.innerHTML = `<b>导入完成：${counts.records} 条记录、${counts.assets} 个附件。</b>${mode !== 'replace' && updated ? `<br><small>覆盖 ${updated} 项。</small>` : ''}${mode === 'replace' ? '<br><small>已保留导入前快照，可在「数据中心 → 导入前快照」里回滚。</small>' : ''}${notes.length ? `<br><small>${notes.slice(0, 6).map(esc).join('<br>')}${notes.length > 6 ? `<br>…还有 ${notes.length - 6} 条` : ''}</small>` : ''}`;
    showImportReport(importDiagLines({ ...diag, ok: true }), { ok: true });
    if (mode === 'replace') renderSnapshotRow();
    toast('导入完成');
  } catch (error) {
    console.error(error);
    const stage = error?.stage || diag.stage || '读取';
    diag.stage = stage;
    diag.error = `${error?.name ? `${error.name}: ` : ''}${error?.message || error}`;
    message.className = 'inline-message error';
    const quota = error?.quota || /quota|storage|空间/i.test(diag.error);
    message.textContent = `导入失败（${stage}）：${error?.message || error}`;
    if (quota) message.textContent += ' —— 先清空回收站、删掉不用的视频，或勾选「只导入数据」再试。';
    showImportReport(importDiagLines({ ...diag, ok: false }));
    toast(`导入失败：${stage}`, 5000, 'error');
  } finally {
    $('#import-file').value = '';
  }
}

/* ---------- 说明中心 ---------- */
let currentDocId = 'usage';
function openHelp(docId = 'usage') {
  currentDocId = docId;
  $('#help-nav').innerHTML = DOC_SECTIONS.map(s => `<button data-doc-nav="${s.id}" class="${s.id === docId ? 'active' : ''}"><i>${s.icon}</i>${esc(s.title)}</button>`).join('');
  showDoc(docId);
  if (!$('#help-dialog').open) $('#help-dialog').showModal();
}
function showDoc(id) {
  const section = DOC_SECTIONS.find(s => s.id === id) || DOC_SECTIONS[0];
  currentDocId = section.id;
  $('#help-nav').querySelectorAll('button').forEach(b => b.classList.toggle('active', b.dataset.docNav === section.id));
  $('#help-body').innerHTML = section.html;
  $('#help-body').scrollTop = 0;
}
async function downloadCurrentDoc() {
  const section = DOC_SECTIONS.find(s => s.id === currentDocId) || DOC_SECTIONS[0];
  const blob = new Blob([docAsMarkdown(section)], { type: 'text/markdown;charset=utf-8' });
  downloadBlob(blob, `米仓-${section.title}.md`);
  toast('说明已下载');
}

/* ---------- 设置与诊断 ---------- */
async function collectDiagnostics() {
  return {
    app: APP_VERSION,
    format: FORMAT_VERSION,
    userAgent: navigator.userAgent,
    language: navigator.language,
    time: now(),
    records: state.records.length,
    live: state.records.filter(isLive).length,
    assets: state.assets.length,
    assetBytes: state.assets.reduce((s, a) => s + (a.size || 0), 0),
    categories: state.categories.length,
    tags: state.tags.length,
    lastError: state.lastError,
    sw: Boolean(navigator.serviceWorker?.controller),
    storage: await storageEstimate(),
  };
}
async function exportDiagnostics() {
  const data = await collectDiagnostics();
  const text = JSON.stringify(data, null, 2);
  const filename = `米仓诊断-${today()}.json`;
  const dialog = $('#simple-dialog');
  $('#simple-content').innerHTML = `<h3>诊断信息</h3>
    <p class="hint">发给开发者时，用「分享成文件」最稳；也可以直接复制全文。</p>
    ${diagnosticActions(text, filename)}
    <pre class="diag-pre" id="diag-pre-text"></pre>
    <div class="compact-actions"><button class="secondary-btn" id="diag-close">关闭</button></div>`;
  $('#diag-pre-text').textContent = text;
  bindDiagnosticActions($('#simple-content'), text, filename);
  $('#diag-close').onclick = () => dialog.close();
  dialog.showModal();
}
async function repairCache() {
  try {
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map(r => r.unregister()));
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
    location.reload();
  } catch (error) {
    toast(`清理失败：${error.message}`, 4000, 'error');
  }
}

/* ---------- 主题切换 ---------- */
function bindTheme() {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener?.('change', () => {
    if (state.theme === 'system') document.documentElement.dataset.theme = 'system';
  });
}

/* ---------- 启动 ---------- */
function bindEvents() {
  // 导航
  $$('[data-nav]').forEach(el => el.addEventListener('click', event => {
    event.preventDefault();
    switchView(el.dataset.nav);
  }));
  document.addEventListener('scroll', () => {
    $('.topbar').classList.toggle('scrolled', window.scrollY > 4);
  }, { passive: true });

  // 搜索
  let searchTimer = null;
  $('#search').addEventListener('input', event => {
    const value = event.target.value;
    $('#clear-search').hidden = !value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = value;
      state.page = 1;
      state.activeShortcut = '';
      renderLibrary();
    }, 140);
  });
  $('#clear-search').onclick = () => {
    $('#search').value = '';
    $('#clear-search').hidden = true;
    state.search = '';
    state.page = 1;
    renderLibrary();
  };

  // 类型 / 密度
  $('#type-tabs').addEventListener('click', event => {
    const btn = event.target.closest('[data-type]');
    if (!btn) return;
    state.type = btn.dataset.type;
    state.page = 1;
    state.activeShortcut = '';
    renderLibrary();
  });
  $('#density').addEventListener('click', event => {
    const btn = event.target.closest('[data-density]');
    if (!btn) return;
    state.density = btn.dataset.density;
    renderLibrary();
  });

  // 筛选
  $('#toggle-filters').onclick = () => $('#filter-panel').classList.toggle('hidden');
  $('#filter-groups').addEventListener('change', event => {
    const nameSelect = event.target.closest('[data-filter-field-name]');
    if (nameSelect) {
      const groupIndex = Number(nameSelect.dataset.filterFieldName);
      state.page = 1;
      state.activeShortcut = '';
      const name = nameSelect.value;
      setSlotValueAt(groupIndex, name ? encodeFieldValue(name, '*') : '');
      renderLibrary();
      return;
    }
    const select = event.target.closest('[data-filter-key]');
    if (!select) return;
    const groupIndex = Number(select.dataset.filterSlot || 0);
    const value = select.value;
    state.page = 1;
    state.activeShortcut = '';
    setSlotValueAt(groupIndex, value);
    renderLibrary();
  });
  $('#filter-groups').addEventListener('click', event => {
    const btn = event.target.closest('[data-reset-filter]');
    if (!btn) return;
    event.preventDefault();
    event.stopPropagation();
    const groupIndex = Number(btn.dataset.resetFilter);
    const label = FILTER_DIMENSIONS[state.filterGroups[groupIndex]]?.label || '';
    resetFilterKey(groupIndex);
    toast(`已重置「${label}」`);
  });
  $('#active-filter-chips')?.addEventListener('click', event => {
    const chip = event.target.closest('[data-chip-filter]');
    if (!chip) return;
    const key = chip.dataset.chipFilter;
    if (key.startsWith('tag:')) {
      state.activeTags.delete(key.slice(4));
      renderLibrary();
      return;
    }
    resetFilterKey(Number(key));
  });
  $('#edit-filter-groups').onclick = openFilterGroupDialog;
  $('#save-filter-shortcut').onclick = async () => {
    const selectedFieldValues = [
      state.filterField,
      ...Object.entries(state.extraSlots)
        .filter(([key, value]) => key.startsWith('field#') && value)
        .map(([, value]) => value),
    ].filter(Boolean);
    for (const raw of selectedFieldValues) {
      const parsed = parseFieldValue(raw);
      const definition = parsed?.fieldId
        ? fieldDefinitionForId(parsed.fieldId)
        : fieldDefinitionForName(parsed?.name);
      if (definition && (definition.archived || !definition.shortcutEligible)) {
        toast(`栏目「${definition.name}」未允许保存为快捷入口`, 3200, 'error');
        return;
      }
    }
    const filter = {};
    if (state.type !== 'all') filter.type = state.type;
    if (state.status) filter.status = state.status;
    if (state.rights) filter.rights = state.rights;
    if (state.rating) filter.rating = state.rating;
    if (state.filterField) filter.field = state.filterField;
    if (state.category) filter.categoryId = state.category;
    if (state.sort !== 'updated') filter.sort = state.sort;
    filter.slots = Object.entries(state.extraSlots)
      .filter(([, value]) => value !== '' && value !== 'all')
      .map(([key, value]) => ({ dim: key.split('#')[0], value }));
    if (!Object.keys(filter).length) { toast('当前没有可保存的筛选条件'); return; }
    const label = state.category ? categoryPath(catOf(state.category)) : [filter.type && TYPES[filter.type]?.short, filter.status && STATUS.find(x => x[0] === filter.status)?.[1]].filter(Boolean).join(' · ') || '自定义筛选';
    state.shortcuts.push({ id: uid(), label, icon: '◆', kind: 'filter', filter });
    await saveShortcuts();
    toast(`已存为快捷入口「${label}」`);
  };
  $('#reset-filters').onclick = () => {
    state.category = ''; state.status = ''; state.rights = ''; state.type = 'all'; state.sort = 'updated';
    state.rating = 0; state.filterField = ''; state.extraSlots = {};
    state.activeTags = new Set(); state.search = ''; state.page = 1; state.activeShortcut = '';
    $('#search').value = ''; $('#clear-search').hidden = true;
    syncFilterInputs();
    renderLibrary();
  };
  $('#tag-chips').addEventListener('click', event => {
    const btn = event.target.closest('[data-filter-tag]');
    if (!btn) return;
    const id = btn.dataset.filterTag;
    if (state.activeTags.has(id)) state.activeTags.delete(id);
    else state.activeTags.add(id);
    state.page = 1;
    state.activeShortcut = '';
    renderLibrary();
  });

  // 快捷入口
  $('#quick-bar').addEventListener('click', event => {
    const add = event.target.closest('[data-shortcut-add]');
    if (add) { switchView('settings'); openShortcutDialog(); return; }
    const btn = event.target.closest('[data-shortcut]');
    if (!btn) return;
    const shortcut = state.shortcuts.find(s => s.id === btn.dataset.shortcut);
    applyShortcut(shortcut);
  });

  // 批量
  $('#select-mode').onclick = () => {
    state.selecting = !state.selecting;
    if (!state.selecting) state.selected.clear();
    renderLibrary();
  };
  $('#cancel-select').onclick = () => { state.selecting = false; state.selected.clear(); renderLibrary(); };
  $('#bulk-all').onclick = () => {
    const all = state.filtered.map(r => r.id);
    if (all.every(id => state.selected.has(id))) all.forEach(id => state.selected.delete(id));
    else all.forEach(id => state.selected.add(id));
    renderLibrary();
  };
  $('#bulk-category').onclick = bulkSetCategory;
  $('#bulk-status').onclick = bulkSetStatus;
  $('#bulk-export').onclick = () => { openExportDialog('selection'); updateExportEstimate(); };
  $('#bulk-delete').onclick = () => softDelete([...state.selected]);

  // 卡片
  $('#record-grid').addEventListener('click', event => {
    const card = event.target.closest('[data-record]');
    if (!card) return;
    const id = card.dataset.record;
    if (state.selecting) {
      if (state.selected.has(id)) state.selected.delete(id);
      else state.selected.add(id);
      renderLibrary();
    } else openDetail(id);
  });
  // 键盘：/ 或 Ctrl/⌘+F 聚焦搜索；Esc 关闭最上层弹窗（参考 Raindrop / Eagle 的快速定位习惯）
  document.addEventListener('keydown', event => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(event.target?.tagName) || event.target?.isContentEditable;
    if (!typing && (event.key === '/' || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f'))) {
      event.preventDefault();
      switchView('library');
      $('#search').focus();
      $('#search').select();
      return;
    }
    if (event.key === 'Escape') {
      const open = [...document.querySelectorAll('dialog[open]')].pop();
      if (open) open.close();
    }
  });
  $('#record-grid').addEventListener('keydown', event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const card = event.target.closest('[data-record]');
    if (!card) return;
    event.preventDefault();
    card.click();
  });
  $('#load-more').onclick = () => { state.page += 1; renderLibrary(); };
  $('#empty-add').onclick = () => {
    if ($('#empty-title').textContent === '没有匹配的收藏') $('#reset-filters').click();
    else openEditor();
  };

  // 新增
  $('#quick-add').onclick = () => openEditor();
  $('#fab-add').onclick = () => openEditor();
  $('#video-poster').onclick = () => {
    const list = videoSourcesForEditor();
    if (!list.length) { toast('先选一个视频文件', 2600, 'error'); return; }
    openPosterDialog(list[0].key.startsWith('asset:') ? 'asset' : 'pending', list[0].key);
  };
  $('#all-tags').onclick = openTagDialog;
  $('#pick-avatar').onclick = () => $('#avatar-file').click();
  $('#avatar-file').onchange = event => { if (event.target.files[0]) setAvatar(event.target.files[0]); event.target.value = ''; };
  $('#clear-avatar').onclick = () => { localStorage.removeItem(AVATAR_KEY); renderAvatar(); toast('已恢复默认头像'); };
  $('#add-record').onclick = () => openEditor();

  // 编辑器
  $('#record-form').addEventListener('submit', saveEditor);
  $('input[name="type"]').forEach(input => input.addEventListener('change', () => {
    if (state.editing) {
      state.editing.fields = readCustomFields();
      state.editing.type = input.value;
      renderTemplateFields(state.editing, input.value);
    }
    updateTypeFields();
  }));
  $('#clip-range').addEventListener('input', syncClipTimeFields);
  $('#add-field').onclick = () => { addCustomFieldRow('', ''); };
  $('#custom-fields').addEventListener('input', event => {
    const row = event.target.closest('[data-field-row]');
    if (!row) return;
    const key = event.target.dataset.fieldPart;
    if (key) row.dataset[key] = event.target.value;
  });
  $('#custom-fields').addEventListener('click', event => {
    const del = event.target.closest('[data-remove-field]');
    if (del) { del.closest('[data-field-row]').remove(); syncCustomFieldsEmpty(); }
  });
  $('#import-text').onclick = () => $('#text-file').click();
  $('#text-file').onchange = event => {
    if (event.target.files[0]) importTextFile(event.target.files[0]);
    event.target.value = '';
  };
  $('#chapter-list').addEventListener('click', event => {
    const range = event.target.closest('[data-chapter-range]');
    if (range) {
      const from = Math.max(1, Number($('#chapter-range-from').value) || 1);
      const to = Math.min(state.chapters.length, Number($('#chapter-range-to').value) || state.chapters.length);
      if (to < from) { toast('结束章节不能早于开始章节', 3000, 'error'); return; }
      state.chapterPick = new Set(Array.from({ length: to - from + 1 }, (_, i) => from - 1 + i));
      applyChapterPick(); renderChapterList(); return;
    }
    const toggle = event.target.closest('[data-chapter-toggle]');
    if (toggle) {
      const index = Number(toggle.dataset.chapterToggle);
      state.chapterPick.has(index) ? state.chapterPick.delete(index) : state.chapterPick.add(index);
      applyChapterPick(); renderChapterList();
    }
    const all = event.target.closest('[data-chapter-all]');
    if (all) { state.chapters.forEach((_, i) => state.chapterPick.add(i)); applyChapterPick(); renderChapterList(); }
  });
  $$('input[name="video-mode"]').forEach(input => input.onchange = updateVideoModeFields);
  $$('.close-editor').forEach(b => b.onclick = () => $('#editor-dialog').close());
  $$('input[name="type"]').forEach(input => input.onchange = updateTypeFields);
  $('#attachments').onchange = event => {
    state.pendingFiles.push(...[...event.target.files]);
    event.target.value = '';
    updateTypeFields();
    renderEditorAssets();
  };
  $('#existing-assets').addEventListener('click', event => {
    const removeSaved = event.target.closest('[data-remove-asset]');
    const removePending = event.target.closest('[data-remove-pending]');
    const setCover = event.target.closest('[data-set-cover]');
    const setPendingCover = event.target.closest('[data-set-pending-cover]');
    if (removeSaved) { state.removedAssetIds.add(removeSaved.dataset.removeAsset); renderEditorAssets(); }
    if (removePending) {
      const index = Number(removePending.dataset.removePending);
      state.pendingFiles.splice(index, 1);
      if (state.pendingCoverIndex === index) state.pendingCoverIndex = null;
      renderEditorAssets();
    }
    if (setCover) { state.editing.coverAssetId = setCover.dataset.setCover; state.pendingCoverIndex = null; renderEditorAssets(); }
    if (setPendingCover) { state.pendingCoverIndex = Number(setPendingCover.dataset.setPendingCover); renderEditorAssets(); }
  });
  const drop = $('#file-drop');
  ['dragenter', 'dragover'].forEach(type => drop.addEventListener(type, e => { e.preventDefault(); drop.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach(type => drop.addEventListener(type, e => { e.preventDefault(); drop.classList.remove('dragover'); }));
  drop.addEventListener('drop', e => {
    state.pendingFiles.push(...[...e.dataTransfer.files]);
    renderEditorAssets();
  });

  // 详情
  $('#detail-content').addEventListener('click', async event => {
    if (event.target.closest('.close-detail')) { $('#detail-dialog').close(); return; }
    const record = state.records.find(r => r.id === detailRecordId);
    if (!record) return;
    const action = event.target.closest('[data-detail-action]')?.dataset.detailAction;
    if (action === 'copy') copyRecord(record);
    if (action === 'read') openReader(record);
    if (action === 'edit') { $('#detail-dialog').close(); openEditor(record); }
    if (action === 'delete') { $('#detail-dialog').close(); softDelete([record.id]); }
    if (action === 'export') exportOneRecord(record);
    if (action === 'download-all') {
      for (const id of record.assetIds) {
        const meta = assetOf(id);
        const blob = await getBlob(id);
        if (meta && blob) downloadBlob(blob, meta.name);
        await new Promise(r => setTimeout(r, 350));
      }
    }
    if (action === 'share') {
      const cacheKey = record.id;
      if (state.detailShareKey === cacheKey && state.detailShareFiles?.length) {
        const shared = await sharePreparedFiles(state.detailShareFiles, record.title);
        if (shared) return;
      }
      const parts = [];
      for (const id of record.assetIds) {
        const meta = assetOf(id);
        const blob = await getBlob(id);
        if (meta && blob) parts.push({ blob, name: meta.name });
      }
      const files = prepareShareFiles(parts);
      if (files.length) {
        state.detailShareFiles = files;
        state.detailShareKey = cacheKey;
        toast('附件已备好，再点一次「分享附件」就能选应用', 3500);
        return;
      }
      const support = await shareFiles(parts, record.title);
      if (!support) {
        // 真实探测不支持时退回文件夹 / 逐个下载，别只弹一句“不支持”
        if (await saveBlobsToFolder(parts, { folderName: record.title || '米仓附件' })) {
          toast('已保存到所选文件夹');
        } else {
          for (const part of parts) {
            downloadBlob(part.blob, part.name);
            await new Promise(r => setTimeout(r, 350));
          }
          toast('此浏览器不支持分享，已改为逐个下载', 3500);
        }
      }
    }
    const play = event.target.closest('[data-play-asset]');
    if (play) {
      const id = play.dataset.playAsset;
      const url = await assetUrl(id, true);
      const wrap = $(`[data-video-asset="${CSS.escape(id)}"]`);
      if (wrap && url) {
        wrap.innerHTML = `<video controls autoplay playsinline src="${url}"></video>
          <div class="asset-tools"><button data-download-asset="${esc(id)}">下载</button></div>`;
      }
    }
    const downloadAsset = event.target.closest('[data-download-asset]');
    if (downloadAsset) {
      const id = downloadAsset.dataset.downloadAsset;
      const meta = assetOf(id);
      const blob = await getBlob(id);
      if (meta && blob) downloadBlob(blob, meta.name);
    }
    const view = event.target.closest('[data-view-asset]');
    if (view) {
      const images = record.assetIds.map(assetOf).filter(a => a?.mime.startsWith('image/'));
      showViewer(images.findIndex(a => a.id === view.dataset.viewAsset));
    }
    const cover = event.target.closest('[data-open-viewer]');
    if (cover) showViewer(Number(cover.dataset.openViewer));
  });

  // 阅读器：单独的阅读界面，避免把长正文塞在资料详情页。
  $('#reader-content').addEventListener('click', event => {
    if (event.target.closest('[data-reader-close]')) { $('#reader-dialog').close(); return; }
    const chapter = event.target.closest('[data-reader-chapter]');
    if (chapter) { readerChapterIndex = Number(chapter.dataset.readerChapter); readerPageIndex = 0; renderReader(); return; }
    if (event.target.closest('[data-reader-prev]')) moveReaderPage(-1);
    if (event.target.closest('[data-reader-next]')) moveReaderPage(1);
    const font = event.target.closest('[data-reader-font]');
    if (font) { readerPrefs.fontSize = Math.max(14, Math.min(28, readerPrefs.fontSize + Number(font.dataset.readerFont))); saveReaderPrefs(); renderReader(); }
  });
  $('#reader-content').addEventListener('input', event => {
    if (event.target.matches('[data-reader-font-size]')) readerPrefs.fontSize = Number(event.target.value);
    if (event.target.matches('[data-reader-line]')) readerPrefs.lineHeight = Number(event.target.value);
    saveReaderPrefs();
    const page = $('#reader-content .reader-page');
    const text = $('#reader-content .reader-text');
    if (text) { text.style.fontSize = readerPrefs.fontSize + 'px'; text.style.lineHeight = readerPrefs.lineHeight; }
  });
  $('#reader-content').addEventListener('change', event => {
    if (event.target.matches('[data-reader-background]')) { readerPrefs.background = event.target.value; saveReaderPrefs(); renderReader(); }
  });
  $('#reader-dialog').addEventListener('click', event => { if (event.target === $('#reader-dialog')) $('#reader-dialog').close(); });

  // 查看器
  $('#viewer-close').onclick = () => $('#viewer-dialog').close();
  $('#viewer-prev').onclick = () => { viewerIndex = (viewerIndex + viewerItems.length - 1) % viewerItems.length; viewerScale = 1; paintViewer(); };
  $('#viewer-next').onclick = () => { viewerIndex = (viewerIndex + 1) % viewerItems.length; viewerScale = 1; paintViewer(); };
  $('#viewer-zoom-in').onclick = () => { viewerScale = Math.min(5, viewerScale + 0.25); paintViewer(); };
  $('#viewer-zoom-out').onclick = () => { viewerScale = Math.max(1, viewerScale - 0.25); paintViewer(); };
  $('#viewer-zoom-reset').onclick = () => { viewerScale = 1; paintViewer(); };
  $('#viewer-dialog').addEventListener('click', event => { if (event.target === $('#viewer-dialog')) $('#viewer-dialog').close(); });

  // 分类标签
  $('#add-category').onclick = () => addCategory();
  $('#add-tag').onclick = () => addTag();
  $('#add-tag-group').onclick = () => addTagGroup();
  $('#category-list').addEventListener('click', event => {
    const add = event.target.closest('[data-add-child]');
    const edit = event.target.closest('[data-edit-category]');
    const del = event.target.closest('[data-delete-category]');
    const quick = event.target.closest('[data-quick-category]');
    const toggle = event.target.closest('[data-toggle-category]');
    if (toggle) {
      const id = toggle.dataset.toggleCategory;
      state.collapsedCats.has(id) ? state.collapsedCats.delete(id) : state.collapsedCats.add(id);
      saveCollapse();
      renderManage();
      return;
    }
    if (add) addCategory(add.dataset.addChild);
    if (edit) addCategory(null, edit.dataset.editCategory);
    if (del) deleteCategory(del.dataset.deleteCategory);
    if (quick) makeCategoryShortcut(quick.dataset.quickCategory);
  });
  $('#tag-list').addEventListener('click', event => {
    const edit = event.target.closest('[data-edit-tag]');
    const del = event.target.closest('[data-delete-tag]');
    const toggle = event.target.closest('[data-toggle-tag-group]');
    const addIn = event.target.closest('[data-add-tag-to-group]');
    const sub = event.target.closest('[data-add-tag-subgroup]');
    const rename = event.target.closest('[data-rename-tag-group]');
    const delGroup = event.target.closest('[data-delete-tag-group]');
    if (toggle) {
      const path = toggle.dataset.toggleTagGroup;
      state.collapsedTags.has(path) ? state.collapsedTags.delete(path) : state.collapsedTags.add(path);
      saveCollapse();
      renderManage();
      return;
    }
    if (addIn) { addTag(null, addIn.dataset.addTagToGroup); return; }
    if (sub) { addTagGroup(sub.dataset.addTagSubgroup); return; }
    if (rename) { renameTagGroup(rename.dataset.renameTagGroup); return; }
    if (delGroup) { deleteTagGroup(delGroup.dataset.deleteTagGroup); return; }
    if (edit) addTag(edit.dataset.editTag);
    if (del) deleteTag(del.dataset.deleteTag);
  });
  $('#collapse-all-categories').onclick = () => {
    state.categories.forEach(c => { if (state.categories.some(x => x.parentId === c.id)) state.collapsedCats.add(c.id); });
    saveCollapse();
    renderManage();
  };
  $('#expand-all-categories').onclick = () => { state.collapsedCats.clear(); saveCollapse(); renderManage(); };
  $('#collapse-all-tags').onclick = () => {
    for (const t of state.tags) for (const path of groupAncestors(t.group || '未分组')) state.collapsedTags.add(path);
    saveCollapse();
    renderManage();
  };
  $('#expand-all-tags').onclick = () => { state.collapsedTags.clear(); saveCollapse(); renderManage(); };

  // 数据中心
  $('#open-export').onclick = () => openExportDialog(state.selected.size ? 'selection' : 'full');
  $('#export-json').onclick = async () => {
    try {
      const result = await exportJson();
      await deliverExport([result], `已导出数据 JSON：${formatSize(result.size)}`);
    } catch (error) { toast(`导出失败：${error.message}`, 4000, 'error'); }
  };
  $('#export-selected-quick').onclick = () => {
    if (!state.selected.size) { toast('先在资料库里选择要导出的记录', 3500, 'error'); switchView('library'); return; }
    openExportDialog('selection');
  };
  $$('input[name="export-mode"]').forEach(input => input.addEventListener('change', updateExportEstimate));
  $('#start-export').onclick = startExport;
  $$('.close-export').forEach(b => b.onclick = () => $('#export-dialog').close());
  $('#export-result').addEventListener('click', async event => {
    const save = event.target.closest('[data-save-part]');
    if (save) {
      const part = state.exportParts[Number(save.dataset.savePart)];
      if (!part) return;
      const done = await saveBlob(part.blob, part.name);
      if (!done) downloadBlob(part.blob, part.name);
      return;
    }
    if (event.target.id === 'save-all-parts') {
      for (const part of state.exportParts) {
        const done = await saveBlob(part.blob, part.name);
        if (!done) downloadBlob(part.blob, part.name);
        if (state.exportParts.length > 1) await new Promise(r => setTimeout(r, 400));
      }
      toast('已开始保存，请留意浏览器的下载提示');
    }
    if (event.target.id === 'share-folder') {
      const done = await saveBlobsToFolder(state.exportParts, { folderName: '米仓备份' });
      toast(done === true ? '已写入所选文件夹' : done === 'cancelled' ? '已取消' : '这个浏览器不支持选择文件夹', 4000, done === true ? 'info' : 'error');
      return;
    }
    if (event.target.id === 'share-parts') {
      if (!canShareFiles()) {
        toast('这个浏览器不支持把文件交给系统分享面板；可以「保存到文件夹」，或先下载再从文件管理器分享', 5000, 'error');
        return;
      }
      state.exportShareFiles = state.exportShareFiles?.length ? state.exportShareFiles : prepareShareFiles(state.exportParts);
      if (!state.exportShareFiles.length) {
        toast('文件还没准备好，请稍后再点一次', 3500, 'error');
        return;
      }
      const ok = await sharePreparedFiles(state.exportShareFiles, '米仓备份');
      if (!ok) toast('分享面板没有打开，可改用「保存到文件夹」', 4000, 'error');
    }
  });
  $('#import-backup').onclick = () => $('#import-file').click();
  $('#import-file').onchange = event => { if (event.target.files.length) handleImport([...event.target.files]); };
  $('#import-folder-btn').onclick = () => $('#import-folder').click();
  $('#import-folder').onchange = event => {
    const files = [...event.target.files].filter(f => /\.(zip|json)$/i.test(f.name));
    if (!files.length) { toast('这个文件夹里没有找到 zip 或 json 备份', 3500, 'error'); return; }
    handleImport(files);
    event.target.value = '';
  };
  $('#check-assets').onclick = async event => {
    const btn = event.currentTarget;
    const box = $('#integrity-result');
    btn.disabled = true;
    btn.textContent = '检查中…';
    box.innerHTML = '<p class="hint">正在核对记录、附件和分类关系…</p>';
    let report = null;
    try {
      report = await checkIntegrity();
      state.integrityReport = report;
      renderIntegrity(report);
      $('#repair-assets').disabled = report.problems === 0;
    } catch (error) {
      box.innerHTML = `<p class="hint">检查失败：${esc(error.message)}</p>`;
    } finally {
      btn.disabled = false;
      btn.textContent = report ? '重新检查' : '开始检查';
    }
  };
  $('#repair-assets').onclick = async () => {
    const report = state.integrityReport;
    if (!report) return;
    const ok = await confirmDialog({
      title: '修复资料关系',
      html: `<p>会做三件事：把指向不存在文件的记录清理干净、把父级丢失的分类改成一级分类、删掉没有任何记录引用的附件。</p>
        <p class="hint">不会删除任何有记录在用的文件，也不会去猜缺失文件的内容。</p>`,
      confirmText: '开始修复',
    });
    if (!ok) return;
    $('#repair-assets').disabled = true;
    $('#integrity-result').innerHTML = '<p class="hint">正在修复…</p>';
    try {
      const done = await repairIntegrity();
      await refresh();
      const again = await checkIntegrity();
      state.integrityReport = again;
      renderIntegrity(again, done);
      $('#repair-assets').disabled = again.problems === 0;
      toast('修复完成');
    } catch (error) {
      $('#integrity-result').innerHTML = `<p class="hint">修复失败：${esc(error.message)}</p>`;
      $('#repair-assets').disabled = false;
    }
  };
  $('#rollback-import').onclick = async () => {
    const info = await snapshotInfo().catch(() => null);
    if (!info) { toast('没有可回滚的快照', 4000, 'error'); return; }
    const ok = await confirmDialog({
      title: '回滚到导入前',
      html: `<p>当前全部记录、分类、标签和附件会被 <b>${new Date(info.at).toLocaleString('zh-CN')}</b> 的快照整体替换。</p>
        <p class="hint">快照里是 ${info.counts?.records || 0} 条记录、${info.counts?.assets || 0} 个附件。替换之后不能再撤销，建议先导出一份当前数据。</p>`,
      confirmText: '确认回滚',
      danger: true,
    });
    if (!ok) return;
    $('#rollback-import').disabled = true;
    try {
      await restoreSnapshot();
      await refresh();
      renderSnapshotRow();
      toast('已回滚到导入前的状态');
    } catch (error) {
      toast(`回滚失败：${error.message}`, 5000, 'error');
      renderSnapshotRow();
    }
  };
  $('#drop-snapshot').onclick = async () => {
    const ok = await confirmDialog({
      title: '删除导入前快照',
      html: '<p>删掉之后就不能再回滚到上一次导入前的状态，已经导入的数据不受影响。</p>',
      confirmText: '删除',
      danger: true,
    });
    if (!ok) return;
    await dropSnapshot().catch(() => {});
    renderSnapshotRow();
    toast('快照已删除，配额已释放');
  };
  $('#open-trash').onclick = openTrash;
  $('#simple-content').addEventListener('click', async event => {
    if (event.target.id === 'close-simple') { $('#simple-dialog').close(); return; }
    const restore = event.target.closest('[data-restore]');
    const purge = event.target.closest('[data-purge]');
    if (restore) {
      const record = state.records.find(r => r.id === restore.dataset.restore);
      if (record) {
        record.deletedAt = null;
        record.updatedAt = now();
        await put('records', record);
        await refresh();
        openTrash();
        toast('已恢复');
      }
    }
    if (purge && await askConfirm('彻底删除这条记录？附件不会自动删除。')) {
      await remove('records', purge.dataset.purge);
      await refresh();
      openTrash();
    }
    if (event.target.id === 'purge-trash' && await askConfirm('彻底删除回收站中的全部记录？此操作无法恢复。')) {
      const ids = state.records.filter(r => r.deletedAt).map(r => r.id);
      await removeMany('records', ids);
      await refresh();
      openTrash();
      toast('回收站已清空');
    }
  });
  $('#wipe-data').onclick = async () => {
    if (!await askConfirm('危险操作：会删除当前浏览器中米仓的全部收藏、附件、分类和标签。建议先导出备份。继续？')) return;
    if (!await askConfirm('最后确认：清空后无法从本机恢复。你确定要继续吗？')) return;
    for (const store of ['records', 'assets', 'categories', 'tags', 'meta', 'blobs']) await clearStore(store);
    state.selected.clear();
    state.selecting = false;
    await refresh();
    await loadShortcuts();
    renderAll();
    toast('本地数据已清空');
  };

  // 设置
  ['theme-setting', 'density-setting', 'sort-setting'].forEach(id => $('#' + id).onchange = saveSettings);
  $('#add-shortcut').onclick = () => openShortcutDialog();
  $('#shortcut-list').addEventListener('click', async event => {
    const edit = event.target.closest('[data-shortcut-edit]');
    const del = event.target.closest('[data-shortcut-delete]');
    const up = event.target.closest('[data-shortcut-up]');
    const down = event.target.closest('[data-shortcut-down]');
    if (edit) openShortcutDialog(edit.dataset.shortcutEdit);
    if (del) {
      const item = state.shortcuts.find(s => s.id === del.dataset.shortcutDelete);
      if (item && await askConfirm(`删除快捷入口「${item.label}」？`)) {
        state.shortcuts = state.shortcuts.filter(s => s.id !== item.id);
        saveShortcuts();
      }
    }
    if (up || down) {
      const id = up?.dataset.shortcutUp || down?.dataset.shortcutDown;
      const index = state.shortcuts.findIndex(s => s.id === id);
      const target = up ? index - 1 : index + 1;
      if (index >= 0 && target >= 0 && target < state.shortcuts.length) {
        [state.shortcuts[index], state.shortcuts[target]] = [state.shortcuts[target], state.shortcuts[index]];
        saveShortcuts();
      }
    }
  });
  $('#edit-editor-layout').onclick = openEditorLayoutDialog;
  $('#add-field-definition').onclick = () => openFieldDefinitionDialog();
  $('#export-field-template').onclick = exportFieldTemplate;
  $('#import-field-template').onclick = () => {
    fieldTemplateImportMode = 'merge';
    $('#field-template-file').click();
  };
  $('#replace-field-template').onclick = () => {
    fieldTemplateImportMode = 'replace';
    $('#field-template-file').click();
  };
  $('#field-template-file').onchange = event => {
    const file = event.target.files?.[0];
    if (file) importFieldTemplate(file, fieldTemplateImportMode);
    event.target.value = '';
  };
  $('#field-definition-list').addEventListener('click', event => {
    const edit = event.target.closest('[data-field-edit]');
    const archive = event.target.closest('[data-field-archive]');
    const restore = event.target.closest('[data-field-restore]');
    if (edit) openFieldDefinitionDialog(edit.dataset.fieldEdit);
    if (archive) archiveFieldDefinition(archive.dataset.fieldArchive, true);
    if (restore) archiveFieldDefinition(restore.dataset.fieldRestore, false);
  });
  const fieldInput = $('#field-name-input');
  if (fieldInput) {
    $('#add-field-name').onclick = async () => { await addFieldName(fieldInput.value); fieldInput.value = ''; };
    fieldInput.addEventListener('keydown', async event => {
      if (event.key === 'Enter') { event.preventDefault(); await addFieldName(fieldInput.value); fieldInput.value = ''; }
    });
    $('#field-name-list').addEventListener('click', async event => {
      const btn = event.target.closest('[data-remove-field-name]');
      if (!btn) return;
      const name = btn.dataset.removeFieldName;
      state.fieldNames = state.fieldNames.filter(x => x !== name);
      await setMeta('fieldNames', state.fieldNames);
      renderFieldNames();
      renderFilterGroups();
    });
  }
  $('#download-app-package').onclick = downloadAppPackage;
  $('#open-online-app').onclick = () => window.open(APP_URL, '_blank', 'noopener');
  $('#copy-online-link').onclick = async () => {
    try { await navigator.clipboard.writeText(APP_URL); toast('链接已复制'); }
    catch { toast(APP_URL, 5000); }
  };
  $('#open-source-repo').onclick = () => window.open(REPO_URL, '_blank', 'noopener');
  $('#open-release-page').onclick = () => window.open(RELEASE_URL, '_blank', 'noopener');
  $('#open-help').onclick = () => openHelp('usage');
  $('#help-btn').onclick = () => openHelp('usage');
  $$('[data-doc]').forEach(btn => btn.addEventListener('click', () => openHelp(btn.dataset.doc)));
  $('#help-nav').addEventListener('click', event => {
    const btn = event.target.closest('[data-doc-nav]');
    if (btn) showDoc(btn.dataset.docNav);
  });
  $('#download-current-doc').onclick = downloadCurrentDoc;
  $$('.close-help').forEach(b => b.onclick = () => $('#help-dialog').close());
  $('#close-help-btn').onclick = () => $('#help-dialog').close();
  $('#download-docs').onclick = () => {
    downloadBlob(new Blob([allDocsMarkdown()], { type: 'text/markdown;charset=utf-8' }), '米仓-全部说明.md');
    toast('说明已下载');
  };
  // 背景与卡片
  $('#wallpaper-source').onchange = () => saveAppearance({ source: $('#wallpaper-source').value });
  $('#wallpaper-color').oninput = () => saveAppearance({ color: $('#wallpaper-color').value });
  $('#card-strength').oninput = () => saveAppearance({ alpha: Number($('#card-strength').value) / 100 });
  $('#wallpaper-presets').addEventListener('click', event => {
    const btn = event.target.closest('[data-preset]');
    if (btn) saveAppearance({ preset: btn.dataset.preset, source: 'preset' });
  });
  $('#home-wallpaper-source').onchange = () => saveAppearance({ homeSource: $('#home-wallpaper-source').value });
  $('#home-wallpaper-color').oninput = () => saveAppearance({ homeColor: $('#home-wallpaper-color').value });
  $('#home-wallpaper-presets').addEventListener('click', event => {
    const btn = event.target.closest('[data-home-preset]');
    if (btn) saveAppearance({ homePreset: btn.dataset.homePreset, homeSource: 'preset' });
  });
  $('#pick-home-wallpaper').onclick = () => $('#home-wallpaper-file').click();
  $('#home-wallpaper-file').onchange = async event => {
    const file = event.target.files[0]; event.target.value = '';
    if (!file) return;
    try {
      const image = await makeWallpaperDataUrl(file);
      await saveAppearance({ homeImage: image, homeSource: 'custom' });
      toast('首页背景已更新');
    } catch (error) { toast(error?.message || '这张图片读不了，换一张试试', 4500, 'error'); }
  };
  $('#clear-home-wallpaper').onclick = () => saveAppearance({ homeImage: '', homeSource: 'none' });
  $('#pick-wallpaper').onclick = () => $('#wallpaper-file').click();
  $('#wallpaper-file').onchange = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      const image = await makeWallpaperDataUrl(file);
      await saveAppearance({ image, source: 'custom' });
      toast('壁纸已更新（不进备份，只存在这台设备）');
    } catch (error) {
      const quota = error?.name === 'QuotaExceededError' || /quota|space/i.test(error?.message || '');
      toast(quota ? '浏览器空间不够，壁纸没存下。清理一些大文件再试。'
        : error?.message || '这张图片读不了，换一张试试', 4500, 'error');
    }
  };
  $('#clear-wallpaper').onclick = () => saveAppearance({ image: '', source: 'none' });
  $('#reset-appearance').onclick = () => { saveAppearance(appearanceDefaults()); toast('首页与内部背景均已恢复默认'); };
  $('#open-field-help').onclick = openFieldHelp;
  $('#open-field-help-editor').onclick = openFieldHelp;

  $('#check-update').onclick = async () => {
    if (!swRegistration) { toast('当前浏览器不支持离线更新'); return; }
    try {
      await swRegistration.update();
      toast(swRegistration.waiting ? '发现新版本，刷新页面即可使用' : '已是最新版本');
      if (swRegistration.waiting) showUpdateBanner();
    } catch { toast('检查更新失败，请检查网络'); }
  };
  $('#repair-cache').onclick = repairCache;
  $('#export-logs').onclick = exportDiagnostics;

  // 快捷入口表单
  $('#shortcut-kind').onchange = updateShortcutFields;
  $$('.close-shortcut').forEach(b => b.onclick = () => $('#shortcut-dialog').close());
  $('#shortcut-form').addEventListener('submit', saveShortcutForm);
}

function updateShortcutFields() {
  const kind = $('#shortcut-kind').value;
  $('#shortcut-view-field').classList.toggle('hidden', kind !== 'view');
  $('#shortcut-search-field').classList.toggle('hidden', kind !== 'search');
  $('#shortcut-filter-field').classList.toggle('hidden', kind !== 'filter');
  $('#shortcut-url-field').classList.toggle('hidden', kind !== 'url');
}

let editingShortcutId = null;
function openShortcutDialog(id = null) {
  const item = id ? state.shortcuts.find(s => s.id === id) : null;
  editingShortcutId = id;
  $('#shortcut-title').textContent = item ? '编辑快捷入口' : '添加快捷入口';
  $('#shortcut-label').value = item?.label || '';
  $('#shortcut-icon').value = item?.icon || '';
  $('#shortcut-kind').value = item?.kind || 'filter';
  $('#shortcut-view').value = item?.view || 'library';
  $('#shortcut-search').value = item?.search || '';
  $('#shortcut-type').value = item?.filter?.type || '';
  $('#shortcut-status').value = item?.filter?.status || '';
  $('#shortcut-category').value = item?.filter?.categoryId || '';
  $('#shortcut-tag').value = item?.filter?.tagId || '';
  $('#shortcut-url').value = item?.url || '';
  updateShortcutFields();
  $('#shortcut-dialog').showModal();
}

async function saveShortcutForm(event) {
  event.preventDefault();
  const label = $('#shortcut-label').value.trim();
  if (!label) { toast('请填写名称', 2600, 'error'); return; }
  const kind = $('#shortcut-kind').value;
  const item = {
    id: editingShortcutId || uid(),
    label,
    icon: $('#shortcut-icon').value.trim(),
    kind,
  };
  if (kind === 'view') item.view = $('#shortcut-view').value;
  if (kind === 'search') item.search = $('#shortcut-search').value.trim();
  if (kind === 'url') {
    const url = safeHttpUrl($('#shortcut-url').value);
    if (!url) { toast('请填写有效的 http / https 网址', 3000, 'error'); return; }
    item.url = url;
  }
  if (kind === 'filter') {
    const previousFilter = state.shortcuts.find(s => s.id === editingShortcutId)?.filter || {};
    item.filter = {
      ...previousFilter,
      type: $('#shortcut-type').value,
      status: $('#shortcut-status').value,
      categoryId: $('#shortcut-category').value,
      tagId: $('#shortcut-tag').value,
    };
  }
  if (editingShortcutId) {
    state.shortcuts = state.shortcuts.map(s => s.id === editingShortcutId ? item : s);
  } else {
    state.shortcuts.push(item);
  }
  await saveShortcuts();
  $('#shortcut-dialog').close();
  toast('快捷入口已保存');
}

/* ---------- 服务工作者 ---------- */
let swRegistration = null;
function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || !location.protocol.startsWith('http')) return;
  navigator.serviceWorker.register('./sw.js').then(reg => {
    swRegistration = reg;
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner();
      });
    });
  }).catch(error => console.warn('Service Worker 注册失败', error));

  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !window.__pendingSwUpdate) return;
    reloading = true;
    location.reload();
  });
}
function showUpdateBanner() {
  if ($('#update-banner')) return;
  const banner = document.createElement('div');
  banner.id = 'update-banner';
  banner.className = 'update-banner';
  banner.innerHTML = '<span>米仓有新版本可用</span><button id="update-now">刷新</button><button id="update-later" aria-label="稍后">×</button>';
  document.body.append(banner);
  $('#update-now').onclick = () => {
    window.__pendingSwUpdate = true;
    if (swRegistration?.waiting) swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
    else location.reload();
  };
  $('#update-later').onclick = () => banner.remove();
}

/* ---------- 启动 ---------- */
function showFatal(error) {
  state.lastError = String(error?.stack || error?.message || error);
  console.error(error);
  $('#app').innerHTML = `<section class="panel" style="margin-top:24px">
    <h2>启动时遇到问题</h2>
    <p class="hint" style="margin:8px 0 12px">${esc(error?.message || '未知错误')}</p>
    <p class="hint" style="margin-bottom:14px">典型原因是旧版离线缓存没有更新。下面的按钮不会删除你的收藏和附件。</p>
    <div class="data-actions">
      <button class="primary-btn" id="fatal-reload">重新加载</button>
      <button class="secondary-btn" id="fatal-repair">清理离线缓存并重载</button>
      <button class="ghost-btn" id="fatal-diagnostic">导出诊断信息</button>
    </div>
    <p class="hint" style="margin-top:14px">如果仍然打不开，请换用无痕窗口，或在浏览器设置里清除该站点的数据（注意：会删除浏览器中的收藏）。</p>
  </section>`;
  $('#fatal-reload').onclick = () => location.reload();
  $('#fatal-repair').onclick = repairCache;
  $('#fatal-diagnostic').onclick = exportDiagnostics;
}

async function boot() {
  document.body.dataset.view = 'library';
  if (/\.netlify\.app$/i.test(location.hostname)) document.body.classList.add('has-netlify-badge');
  renderAvatar();
  applySettings();
  bindTheme();
  fillStaticOptions();
  bindEvents();
  setupSettingsSections();
  // 先把六个筛选格画出来：手机冷启动读 IndexedDB 可能要一两秒，
  // 这段时间里面板不能是空白，否则看着像坏了。
  renderFilterGroups();
  const earlyCacheLine = $('#cache-line');
  if (earlyCacheLine) earlyCacheLine.textContent = '代码缓存：检查中…';
  await initDB();
  await loadShortcuts();
  loadCollapse();
  const savedGroups = await getMeta('filterGroups');
  if (Array.isArray(savedGroups) && savedGroups.length) state.filterGroups = savedGroups.map(key => key === 'rights' ? 'field' : key).filter(key => FILTER_DIMENSIONS[key]);
  const savedTagGroups = await getMeta('tagGroups');
  if (Array.isArray(savedTagGroups) && !state.tagGroups.length) state.tagGroups = savedTagGroups.map(String).filter(Boolean);
  const savedFieldNames = await getMeta('fieldNames');
  if (Array.isArray(savedFieldNames) && !state.fieldNames.length) state.fieldNames = savedFieldNames.map(String).filter(Boolean);
  const savedFieldDefinitions = await getMeta('fieldDefinitions');
  renderFieldNames();
  const savedAppearance = await getMeta('appearance');
  if (savedAppearance && typeof savedAppearance === 'object') state.appearance = savedAppearance;
  applyAppearance();
  const savedLayout = await getMeta('editorHidden');
  if (Array.isArray(savedLayout)) state.editorHidden = new Set(savedLayout);
  renderLayoutSummary();
  await refresh();
  state.fieldDefinitions = savedFieldDefinitions && Array.isArray(savedFieldDefinitions.fields)
    ? normalizeFieldDefinitions(savedFieldDefinitions)
    : migrateLegacyFieldDefinitions({
        fieldNames: state.fieldNames,
        records: state.records,
      });
  await setMeta('fieldDefinitions', state.fieldDefinitions);
  renderFieldNames();
  renderAll();
  await setMeta('lastOpenedAt', now());
  registerServiceWorker();
  $('#app-version-line').textContent = `版本 ${APP_VERSION} · 数据格式 v${FORMAT_VERSION} · 离线可用`;
  const cacheLine = $('#cache-line');
  if (cacheLine) {
    const cacheName = await caches.keys().then(keys => keys.filter(k => k.startsWith('shicang-static')).sort().pop()).catch(() => null);
    cacheLine.textContent = `代码缓存：${cacheName || '未注册'} · 程序 ${APP_VERSION}`;
  }
  navigator.storage?.persist?.().catch(() => {});
  const hash = location.hash.replace('#', '');
  if (['library', 'manage', 'data', 'settings'].includes(hash)) switchView(hash);
  else switchView('library');
}

/* ---------- 背景与卡片 ---------- */
// 壁纸只负责页面最底层；卡片、面板、列表各自有独立底色，所以壁纸再花也不会影响读字。
// 壁纸存在 meta 里（最多一张压缩后的 JPEG），不进备份包，也不占附件配额。
const WALLPAPER_PRESETS = [
  ['warm', '暖砂', 'linear-gradient(160deg,#f7e2ce,#efc3a8 45%,#d99a7e)'],
  ['mint', '薄荷', 'linear-gradient(160deg,#dcecdf,#bcd9c8 50%,#8fbfaa)'],
  ['dusk', '暮蓝', 'linear-gradient(160deg,#dfe4f2,#bfc9e3 50%,#8f9dc4)'],
  ['ink', '墨灰', 'linear-gradient(160deg,#e8e6e1,#cfcbc3 50%,#a9a49b)'],
  ['rose', '藕粉', 'linear-gradient(160deg,#f6e3e6,#e9c8cf 50%,#cf9faa)'],
];
function appearanceDefaults() { return { source: 'none', color: '#eef2f6', preset: 'warm', image: '', alpha: 0.92, homeSource: 'none', homeColor: '#eef2f6', homePreset: 'dusk', homeImage: '' }; }
function applyAppearance() {
  const a = { ...appearanceDefaults(), ...(state.appearance || {}) };
  const root = document.documentElement;
  root.style.setProperty('--card-alpha', String(Math.min(1, Math.max(0.88, a.alpha || 0.92))));
  let image = 'none';
  let homeImage = 'none';
  // background-image 不认纯色值，包成同色渐变才画得出来（4.4 的纯色壁纸其实是失效的）。
  if (a.source === 'color') {
    const color = /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : '#eef2f6';
    image = `linear-gradient(${color},${color})`;
  }
  else if (a.source === 'preset') image = (WALLPAPER_PRESETS.find(p => p[0] === a.preset) || WALLPAPER_PRESETS[0])[2];
  else if (a.source === 'custom' && a.image) image = `url("${a.image}")`;
  if (a.homeSource === 'color') {
    const color = /^#[0-9a-f]{6}$/i.test(a.homeColor || '') ? a.homeColor : '#eef2f6';
    homeImage = `linear-gradient(${color},${color})`;
  } else if (a.homeSource === 'preset') homeImage = (WALLPAPER_PRESETS.find(p => p[0] === a.homePreset) || WALLPAPER_PRESETS[2])[2];
  else if (a.homeSource === 'custom' && a.homeImage) homeImage = `url("${a.homeImage}")`;
  root.style.setProperty('--wallpaper-image', image);
  root.style.setProperty('--home-wallpaper-image', homeImage);
  document.body.classList.toggle('has-wallpaper', image !== 'none');
  document.body.classList.toggle('has-home-wallpaper', homeImage !== 'none');
  renderAppearanceControls();
}
function renderAppearanceControls() {
  const a = { ...appearanceDefaults(), ...(state.appearance || {}) };
  const source = $('#wallpaper-source');
  if (!source) return;
  source.value = a.source;
  $('#wallpaper-color-row').hidden = a.source !== 'color';
  $('#wallpaper-preset-row').hidden = a.source !== 'preset';
  $('#wallpaper-custom-row').hidden = a.source !== 'custom';
  $('#wallpaper-color').value = /^#[0-9a-f]{6}$/i.test(a.color || '') ? a.color : '#eef2f6';
  $('#card-strength').value = String(Math.round((a.alpha || 0.92) * 100));
  const presets = $('#wallpaper-presets');
  presets.innerHTML = WALLPAPER_PRESETS.map(([id, name, css]) => `<button type="button" class="preset-chip ${a.preset === id ? 'on' : ''}" data-preset="${id}" style="background:${css}"><span>${name}</span></button>`).join('');
  $('#wallpaper-note').textContent = a.image ? `已选图片（约 ${formatSize(Math.round(a.image.length * 0.75))}）` : '建议选横向、1600px 以内的图片，会自动压缩。';
  const homeSource = $('#home-wallpaper-source');
  if (homeSource) {
    homeSource.value = a.homeSource;
    $('#home-wallpaper-color-row').hidden = a.homeSource !== 'color';
    $('#home-wallpaper-preset-row').hidden = a.homeSource !== 'preset';
    $('#home-wallpaper-custom-row').hidden = a.homeSource !== 'custom';
    $('#home-wallpaper-color').value = /^#[0-9a-f]{6}$/i.test(a.homeColor || '') ? a.homeColor : '#eef2f6';
    $('#home-wallpaper-note').textContent = a.homeImage ? `已选图片（约 ${formatSize(Math.round(a.homeImage.length * 0.75))}）` : '建议选横向、1600px 以内的图片，会自动压缩。';
    $('#home-wallpaper-presets').innerHTML = WALLPAPER_PRESETS.map(([id, name, css]) => `<button type="button" class="preset-chip ${a.homePreset === id ? 'on' : ''}" data-home-preset="${id}" style="background:${css}"><span>${name}</span></button>`).join('');
  }
  const preview = $('#wallpaper-preview');
  preview.style.background = a.source === 'none' ? 'var(--paper-2)' : (a.source === 'custom' && a.image ? `url("${a.image}") center/cover` : (a.source === 'color' ? a.color : (WALLPAPER_PRESETS.find(p => p[0] === a.preset) || WALLPAPER_PRESETS[0])[2]));
}
async function saveAppearance(patch = {}) {
  state.appearance = { ...appearanceDefaults(), ...(state.appearance || {}), ...patch };
  applyAppearance();
  await setMeta('appearance', state.appearance);
}
// 壁纸压缩：先让浏览器直接解码到目标尺寸（createImageBitmap 的 resize 参数），
// 避免一张 8000px 的原图先整个解码进内存再缩小 —— 手机上那一下最容易把页面顶崩。
const WALLPAPER_MAX_BYTES = 24 * 1024 * 1024;
const WALLPAPER_MAX_SIDE = 1600;
const WALLPAPER_TARGET_CHARS = 900000; // dataURL 字符上限，约 650KB 二进制

async function makeWallpaperDataUrl(file) {
  if (!String(file.type).startsWith('image/')) throw new Error('不是图片文件');
  if (file.size > WALLPAPER_MAX_BYTES) {
    throw new Error(`这张图有 ${formatSize(file.size)}，直接解码会卡住手机。请先裁剪到 ${formatSize(WALLPAPER_MAX_BYTES)} 以内。`);
  }
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { resizeWidth: WALLPAPER_MAX_SIDE, resizeQuality: 'high' });
  } catch {
    bitmap = await createImageBitmap(file); // 老浏览器不支持 resize 参数
  }
  const scale = Math.min(1, WALLPAPER_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  let quality = 0.82;
  let url = canvas.toDataURL('image/jpeg', quality);
  while (url.length > WALLPAPER_TARGET_CHARS && quality > 0.4) {
    quality -= 0.12;
    url = canvas.toDataURL('image/jpeg', quality);
  }
  canvas.width = canvas.height = 0;
  return url;
}
function openFieldHelp() {
  openHelp('fields');
}

// 导入前快照的状态行：有快照才让点「回滚」。
async function renderSnapshotRow() {
  const line = $('#snapshot-line');
  const btn = $('#rollback-import');
  if (!line || !btn) return;
  const del = $('#drop-snapshot');
  const info = await snapshotInfo().catch(() => null);
  if (!info) {
    line.textContent = '还没有快照。做「整库恢复」前会自动留一份。';
    btn.disabled = true;
    if (del) del.disabled = true;
    return;
  }
  const counts = info.counts || {};
  line.textContent = `${new Date(info.at).toLocaleString('zh-CN')} · ${counts.records || 0} 条记录、${counts.assets || 0} 个附件（${info.label || '导入前'}）`;
  btn.disabled = false;
  if (del) del.disabled = false;
}

function renderIntegrity(report, repaired = null) {
  const box = $('#integrity-result');
  const rows = [];
  const line = (label, value, hint = '') => rows.push(`<li><b>${label}</b><span>${value}</span>${hint ? `<small>${esc(hint)}</small>` : ''}</li>`);
  line('记录 / 附件', `${report.live} 条在使用 · 回收站 ${report.trash} 条 · 附件 ${report.assets} 个`);
  line('占用', `图片 ${formatSize(report.typeBytes.image)} · 视频 ${formatSize(report.typeBytes.video)} · 其它 ${formatSize(report.typeBytes.other)} · 回收站 ${formatSize(report.typeBytes.trash)}`);
  if (report.missing.length) line('缺失附件引用', `${report.missing.length} 处`, report.missing.slice(0, 3).map(m => m.record).join('、'));
  if (report.noBlob.length) line('附件元数据在、文件丢了', `${report.noBlob.length} 个`, report.noBlob.slice(0, 3).map(m => m.name).join('、'));
  if (report.badCategory.length) line('指向不存在分类', `${report.badCategory.length} 条`, report.badCategory.slice(0, 3).map(m => m.record).join('、'));
  if (report.badTags.length) line('指向不存在标签', `${report.badTags.length} 条`, report.badTags.slice(0, 3).map(m => m.record).join('、'));
  if (report.orphanAssets.length) line('没人引用的附件', `${report.orphanAssets.length} 个`);
  if (report.orphanCats.length) line('父级丢失的分类', `${report.orphanCats.length} 个`);
  if (report.orphanBlobs.length || report.orphanThumbs.length) line('孤立文件碎片', `${report.orphanBlobs.length + report.orphanThumbs.length} 个`);
  const head = report.ok
    ? `<p class="integrity-ok">检查完成，没有发现问题。</p>`
    : `<p class="integrity-bad">发现 ${report.problems} 处问题。缺失的文件补不回来，但悬空引用和多余碎片可以修。</p>`;
  const fixed = repaired
    ? `<p class="hint">本次修复：记录 ${repaired.records} 条、分类 ${repaired.categories} 个、附件 ${repaired.assets} 个、碎片 ${repaired.blobs} 个。</p>`
    : '';
  box.innerHTML = `${head}${fixed}<ul class="integrity-list">${rows.join('')}</ul>`;
}

function fillStaticOptions() {
  const statusOptions = STATUS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  const rightsOptions = RIGHTS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  const sortOptions = SORTS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  const setOptions = (selector, html) => { const el = $(selector); if (el) el.innerHTML = html; };
  setOptions('#status', statusOptions);
  setOptions('#rights', rightsOptions);
  setOptions('#sort', sortOptions);
  setOptions('#sort-setting', sortOptions);
  setOptions('#shortcut-status', `<option value="">不限</option>${statusOptions}`);
  setOptions('#part-size', PART_SIZES.map(([value, label]) => `<option value="${value}" ${value === PART_SIZES[1][0] ? 'selected' : ''}>${label}</option>`).join(''));
  const initial = { '#sort': state.sort };
  for (const [sel, value] of Object.entries(initial)) { const el = $(sel); if (el) el.value = value; }
}

boot().catch(showFatal);
