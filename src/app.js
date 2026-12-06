// 米仓 4.0 · 应用主逻辑
import {
  initDB, getAll, get, put, putMany, remove, removeMany, clearStore, setMeta, getMeta,
  getBlob, putBlob, deleteBlobs, getAllAssets, storageEstimate,
} from './db.js';
import {
  APP_VERSION, FORMAT_VERSION, TYPES, STATUS, RIGHTS, SORTS, uid, now, today, newRecord,
  normalizeRecord, normalizeCategory, normalizeTag, normalizeAsset, normalizeTagList,
  formatSize, dateLabel, timeLabel, safeHttpUrl, extOf, cleanText,
} from './model.js';
import {
  exportBackup, exportRecords, exportJson, prepareImport, commitPreparedImport,
  checkIntegrity, lastBackupInfo, PART_SIZES,
} from './backup.js';
import { DOC_SECTIONS, docAsMarkdown, allDocsMarkdown } from './docs.js';
import { sha256 } from './zip.js';
import {
  downloadBlob, saveBlob, canShareFiles, shareFiles,
} from './platform.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const PAGE_SIZE = 48;
const DEFAULT_SHORTCUTS = [
  { id: 'sc-all', label: '全部', icon: '▦', kind: 'filter', filter: {} },
  { id: 'sc-triage', label: '待整理', icon: '◇', kind: 'filter', filter: { status: 'triage' } },
  { id: 'sc-web', label: '网址', icon: '↗', kind: 'filter', filter: { type: 'web' } },
  { id: 'sc-recent', label: '最近添加', icon: '＋', kind: 'filter', filter: { sort: 'created' } },
];

const state = {
  records: [], assets: [], categories: [], tags: [],
  view: 'library',
  type: 'all', category: '', status: '', rights: '', sort: 'updated', search: '',
  activeTags: new Set(), density: 'medium',
  selecting: false, selected: new Set(), filtered: [],
  page: 1,
  editing: null, pendingFiles: [], removedAssetIds: new Set(), pendingCoverIndex: null,
  shortcuts: [], activeShortcut: '',
  exportMode: 'full', exportParts: [],
  lastError: null,
};
let toastTimer = null;
let renderToken = 0;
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
  const trashCount = state.records.filter(r => r.deletedAt).length;
  $('#trash-summary').textContent = trashCount ? `回收站中有 ${trashCount} 条收藏。` : '删除的收藏会先进入回收站。';
  updateBackupHint();
}

function renderLibrary() {
  const query = state.search.trim().toLowerCase();
  let rows = state.records.filter(isLive).filter(r => {
    if (state.type !== 'all' && r.type !== state.type) return false;
    if (!categoryMatches(r, state.category)) return false;
    if (state.status && r.content.status !== state.status) return false;
    if (state.rights && r.content.rights !== state.rights) return false;
    if (state.activeTags.size && ![...state.activeTags].every(id => r.tagIds.includes(id))) return false;
    if (query && !recordText(r).includes(query)) return false;
    return true;
  });
  const sortKey = state.sort;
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
    const filtered = Boolean(query || state.type !== 'all' || state.category || state.status || state.rights || state.activeTags.size);
    $('#empty-title').textContent = filtered ? '没有匹配的收藏' : '这里还空着';
    $('#empty-desc').textContent = filtered ? '换个关键词，或重置筛选试试。' : '添加图片组、视频、网址或文本资料。';
    $('#empty-add').textContent = filtered ? '重置筛选' : '添加第一条收藏';
  }
  $('#load-more').classList.toggle('hidden', limited.length >= rows.length);
  $('#active-filter-label').textContent = `${state.category ? categoryPath(catOf(state.category)) : '全部分类'} · ${SORTS.find(s => s[0] === state.sort)?.[1] || '最近修改'}`;

  $$('#type-tabs button').forEach(b => {
    b.classList.toggle('selected', b.dataset.type === state.type);
    b.setAttribute('aria-selected', b.dataset.type === state.type ? 'true' : 'false');
  });
  $$('#density button').forEach(b => b.classList.toggle('selected', b.dataset.density === state.density));

  const activeFilterCount = [state.category, state.status, state.rights].filter(Boolean).length;
  const countDot = $('#filter-count');
  countDot.hidden = activeFilterCount === 0;
  countDot.textContent = activeFilterCount;

  $('#selected-count').textContent = `已选 ${state.selected.size} 条`;
  $('#bulk-bar').classList.toggle('hidden', !state.selecting);
  $('#select-mode').textContent = state.selecting ? '完成' : '选择';
  $('#select-mode').classList.toggle('active', state.selecting);

  // 标签跟着当前范围走：先给「当前分类/筛选结果」里用得最多的标签，再补全库标签
  const scope = state.records.filter(isLive).filter(r => categoryMatches(r, state.category));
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
  const media = r.type === 'image' ? `${c.imageCount ?? imageFiles} 张图片`
    : r.type === 'video' ? `${c.videoCount ?? videoFiles} 个视频`
      : r.type === 'text' ? '文本资料' : '网址';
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
  const filter = $('#category-filter');
  if (filter) filter.innerHTML = `<option value="">所有分类</option>${options}`;
  const shortcut = $('#shortcut-category');
  if (shortcut) shortcut.innerHTML = `<option value="">不限</option>${options}`;
  const tagShortcut = $('#shortcut-tag');
  if (tagShortcut) tagShortcut.innerHTML = `<option value="">不限</option>${state.tags.slice().sort((a, b) => a.name.localeCompare(b.name)).map(t => `<option value="${esc(t.id)}">${esc(t.name)}</option>`).join('')}`;
}

function renderManage() {
  const countAll = id => state.records.filter(r => isLive(r) && categoryMatches(r, id)).length;
  const countOwn = id => state.records.filter(r => isLive(r) && r.categoryId === id).length;
  const rows = [];
  const walk = (parentId, depth) => {
    const list = state.categories.filter(c => (c.parentId || null) === (parentId || null))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN'));
    for (const c of list) {
      rows.push(`<div class="category-row" style="--depth:${depth}">
        <div><b>${depth ? '↳ ' : '▰ '}${esc(c.name)}</b><small>${countAll(c.id)} 条${countOwn(c.id) !== countAll(c.id) ? `（本级 ${countOwn(c.id)}）` : ''}</small></div>
        <span>
          <button data-add-child="${esc(c.id)}">＋子级</button>
          <button data-quick-category="${esc(c.id)}">快捷</button>
          <button data-edit-category="${esc(c.id)}">编辑</button>
          <button data-delete-category="${esc(c.id)}">删除</button>
        </span></div>`);
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);
  $('#category-list').innerHTML = rows.length ? rows.join('') : '<p class="hint">还没有分类。可以先添加一个大分类。</p>';

  const groups = [...new Set(state.tags.map(t => t.group || '未分组'))].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  $('#tag-list').innerHTML = groups.map(group => `<div class="tag-group-title">${esc(group)}</div>${
    state.tags.filter(t => (t.group || '未分组') === group).sort((a, b) => a.name.localeCompare(b.name, 'zh-Hans-CN')).map(t => `<div class="tag-row"><b>${esc(t.name)}</b><small>${state.records.filter(r => isLive(r) && r.tagIds.includes(t.id)).length} 条</small><span><button data-edit-tag="${esc(t.id)}">编辑</button><button data-delete-tag="${esc(t.id)}">删除</button></span></div>`).join('')
  }`).join('') || '<p class="hint">还没有标签。</p>';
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
    $('#storage-badge').textContent = estimate.quota ? `本地 · ${used}` : '本地';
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
    if (f.categoryId && catOf(f.categoryId)) state.category = f.categoryId;
    if (f.tagId && tagOf(f.tagId)) state.activeTags = new Set([f.tagId]);
    if (f.sort) state.sort = f.sort;
  }
  syncFilterInputs();
  switchView('library');
  renderLibrary();
}
function syncFilterInputs() {
  const mapping = { '#category-filter': state.category, '#status-filter': state.status, '#rights-filter': state.rights, '#sort': state.sort };
  for (const [sel, value] of Object.entries(mapping)) {
    const el = $(sel);
    if (el) el.value = value;
  }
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

/* ---------- 编辑器 ---------- */
function updateTypeFields() {
  const type = $('input[name="type"]:checked').value;
  $('#files-field').classList.toggle('hidden', type === 'web' || type === 'text');
  $('#text-field').classList.toggle('hidden', type !== 'text');
  $('#links-field').classList.toggle('hidden', type === 'text');
  $('#files-label').textContent = type === 'video' ? '视频文件（可选）' : '图片 / 视频附件（可选）';
  $('#attachments').accept = type === 'video' ? 'video/*,image/*' : 'image/*,video/*';
  const tools = $('#video-tools');
  if (tools) {
    tools.hidden = type !== 'video' && !state.pendingFiles.some(f => f.type.startsWith('video/'));
  }
  const btn = $('#video-poster');
  if (btn) {
    const vids = videoSourcesForEditor();
    btn.textContent = vids.length > 1 ? `▶ 从视频取一帧（${vids.length} 个可选）` : '▶ 从视频里取一帧当封面';
  }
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
  $('#rights').value = c.rights || 'unmarked';
  $('#local-path').value = c.localPath || '';
  $('#image-count').value = c.imageCount ?? '';
  $('#video-count').value = c.videoCount ?? '';
  $('#quantity-note').value = c.quantityNote || '';
  $('#subjects').value = (c.subjects || []).join(', ');
  $('#clip-start').value = c.previewClip?.start ?? '';
  $('#clip-end').value = c.previewClip?.end ?? '';
  $(`input[name="type"][value="${r.type}"]`).checked = true;
  updateTypeFields();
  const more = $('.more-fields');
  if (more) more.open = true;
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
  saveBtn.disabled = true;

  const type = $('input[name="type"]:checked').value;
  const content = {
    ...(record.content || {}),
    series: $('#series').value.trim(),
    foundAt: $('#found-at').value,
    status: $('#status').value,
    rating: Number($('#rating').value),
    rights: $('#rights').value,
    localPath: $('#local-path').value.trim(),
    imageCount: $('#image-count').value === '' ? null : Number($('#image-count').value),
    videoCount: $('#video-count').value === '' ? null : Number($('#video-count').value),
    quantityNote: $('#quantity-note').value.trim(),
    subjects: $('#subjects').value.split(/[,，]/).map(x => x.trim()).filter(Boolean),
    textContent: $('#text-content').value,
    previewClip: (() => {
      const start = Number($('#clip-start').value);
      const end = Number($('#clip-end').value);
      if (!Number.isFinite(start) && !Number.isFinite(end)) return null;
      return { start: Number.isFinite(start) ? start : 0, end: Number.isFinite(end) ? end : null };
    })(),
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
  const total = state.pendingFiles.length;
  try {
    for (let i = 0; i < total; i++) {
      const file = state.pendingFiles[i];
      saveBtn.textContent = `保存中 ${i + 1}/${total}`;
      try {
        const id = uid();
        const { thumb, width, height } = await makeThumb(file);
        const meta = normalizeAsset({
          id, name: file.name, mime: file.type || 'application/octet-stream',
          size: file.size, width, height, hasThumb: Boolean(thumb), createdAt: now(),
        });
        await putBlob(id, file);
        const poster = posterEdits.get(`pending:${i}`);
        if (poster) { await putBlob(`poster:${id}`, poster); meta.hasThumb = true; }
        if (thumb && !poster) await putBlob(`thumb:${id}`, thumb);
        await put('assets', meta);
        added.push(id);
      } catch (error) {
        console.warn(error);
        toast(`附件处理失败：${file.name}`, 3600, 'error');
      }
    }

    const kept = (record.assetIds || []).filter(id => !state.removedAssetIds.has(id));
    record.assetIds = [...kept, ...added];
    if (state.pendingCoverIndex !== null && added[state.pendingCoverIndex]) {
      record.coverAssetId = added[state.pendingCoverIndex];
    } else if (!record.coverAssetId || state.removedAssetIds.has(record.coverAssetId) || !record.assetIds.includes(record.coverAssetId)) {
      record.coverAssetId = added.find(id => assetOf(id)?.mime.startsWith('image/'))
        || added[0] || record.assetIds[0] || null;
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


/* ---------- 详情 ---------- */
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

  const rows = [
    ['类型', esc(TYPES[record.type].label)],
    ['分类', esc(categoryPath(catOf(record.categoryId)) || '未分类')],
    ['作者', esc(record.author || '—')],
    ['来源', esc(record.source || '—')],
    ['作品 / IP', esc(c.series || '—')],
    ['状态', esc(STATUS.find(x => x[0] === c.status)?.[1] || '仅记录')],
    ['评分', c.rating ? '★'.repeat(c.rating) : '不评'],
    ['版权', esc(RIGHTS.find(x => x[0] === c.rights)?.[1] || '未标注')],
    ['本地位置', esc(c.localPath || '—')],
    ['原始数量', `图片 ${c.imageCount ?? '—'} · 视频 ${c.videoCount ?? '—'} ${esc(c.quantityNote || '')}`],
    ['附件', `${assets.length} 个（图片 ${images.length} / 视频 ${assets.filter(a => a.mime.startsWith('video/')).length}）`],
    ['角色 / 出演者', esc((c.subjects || []).join('、') || '—')],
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
        ${record.links.map(url => `<p><b>网址：</b><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(url)}</a></p>`).join('')}
      </div>
      ${tags.length ? `<div class="detail-tags">${tags.map(t => `<span>${esc(t.name)}</span>`).join('')}</div>` : ''}
      ${record.note ? `<p class="detail-note">${esc(record.note)}</p>` : ''}
      ${c.textContent ? `<div class="text-content">${esc(c.textContent)}</div>` : ''}
      ${assets.length ? `<h3 class="detail-section-title">附件</h3>
        <div class="detail-assets">${assets.map(a => a.mime.startsWith('image/')
          ? `<div class="detail-asset"><button class="asset-open" data-view-asset="${esc(a.id)}"><img data-cover="${esc(a.id)}" alt=""></button></div>`
          : `<div class="detail-asset" data-video-asset="${esc(a.id)}"><div class="file-placeholder" style="width:100%;height:100%;display:grid;place-items:center;font-size:26px;color:var(--ink-3)">▶</div><div class="asset-tools"><button data-play-asset="${esc(a.id)}">播放</button><button data-download-asset="${esc(a.id)}">下载</button></div></div>`).join('')}
        </div>` : ''}
      ${assets.length ? `<div class="data-actions"><button class="ghost-btn" data-detail-action="share">分享附件…</button></div>` : ''}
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
          : `<input name="${esc(field.name)}" value="${esc(field.value ?? '')}" placeholder="${esc(field.placeholder || '')}" ${field.required ? 'required' : ''} autocomplete="off">`}</label>`).join('')}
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

async function addTag(id = null) {
  const old = id ? tagOf(id) : null;
  const values = await dialogForm({
    title: old ? '编辑标签' : '添加标签',
    fields: [
      { name: 'name', label: '标签名称', value: old?.name || '', required: true, placeholder: '例如：汉服' },
      { name: 'group', label: '分组（可空）', value: old?.group === '未分组' ? '' : old?.group || '', placeholder: '例如：风格、来源' },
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
  result.innerHTML = `<h3>导出完成</h3>
    <p>共 ${parts.length} 个文件，合计 ${formatSize(parts.reduce((s, p) => s + p.size, 0))}。请保存到其他位置，不要只留在浏览器里。</p>
    ${parts.map((p, i) => `<div class="file-row"><b>${esc(p.name)}</b><small>${formatSize(p.size)}</small><button class="ghost-btn" data-save-part="${i}">保存</button></div>`).join('')}
    <div class="result-actions">
      ${parts.length > 1 ? '<button class="primary-btn compact" id="save-all-parts">保存全部</button>' : '<button class="primary-btn compact" id="save-all-parts">保存文件</button>'}
      ${canShare ? '<button class="secondary-btn" id="share-parts">分享 / 存到网盘</button>' : ''}
    </div>
    <p class="hint" style="margin-top:8px">手机上没有分享按钮时，说明当前浏览器不支持系统分享；可以直接保存后在文件管理器里移动。</p>`;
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

async function handleImport(files) {
  const message = $('#import-message');
  message.className = 'inline-message';
  message.textContent = `正在读取 ${files.length} 个文件…`;
  try {
    const prepared = await prepareImport(files, {
      verify: true,
      onProgress: p => { message.textContent = `${p.phase || '校验中'}${p.total ? ` · ${p.done}/${p.total}` : ''}`; },
    });
    const counts = prepared.report.counts;
    const notes = [...(prepared.report.notes || []), ...(prepared.report.conflicts || [])];
    const ok = await confirmDialog({
      title: '确认导入',
      html: `<p>收藏 ${counts.records} 条 · 附件 ${counts.assets} 个 · 分类 ${counts.categories} 个 · 标签 ${counts.tags} 个${prepared.report.skipped ? ` · 跳过重复 ${prepared.report.skipped} 项` : ''}</p>
        ${notes.length ? `<p class="hint">${notes.slice(0, 6).map(esc).join('<br>')}${notes.length > 6 ? `<br>…还有 ${notes.length - 6} 条提示` : ''}</p>` : ''}
        <p class="hint">导入会合并到当前资料库，不会覆盖已有记录；ID 冲突会另存为新记录。</p>`,
      confirmText: '开始导入',
    });
    if (!ok) {
      message.textContent = '已取消导入。';
      return;
    }
    message.textContent = '正在写入…';
    await commitPreparedImport(prepared);
    await refresh();
    message.className = 'inline-message';
    message.textContent = `导入完成：${counts.records} 条记录、${counts.assets} 个附件。`;
    toast('导入完成');
  } catch (error) {
    console.error(error);
    message.className = 'inline-message error';
    message.textContent = `导入失败：${error.message}`;
    toast(`导入失败：${error.message}`, 5000, 'error');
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
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `米仓诊断-${today()}.json`);
  toast('诊断信息已导出');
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
  $('#category-filter').onchange = e => { state.category = e.target.value; state.page = 1; state.activeShortcut = ''; renderLibrary(); };
  $('#status-filter').onchange = e => { state.status = e.target.value; state.page = 1; state.activeShortcut = ''; renderLibrary(); };
  $('#rights-filter').onchange = e => { state.rights = e.target.value; state.page = 1; state.activeShortcut = ''; renderLibrary(); };
  $('#sort').onchange = e => { state.sort = e.target.value; state.page = 1; state.activeShortcut = ''; renderLibrary(); };
  $('#save-filter-shortcut').onclick = async () => {
    const filter = {};
    if (state.type !== 'all') filter.type = state.type;
    if (state.status) filter.status = state.status;
    if (state.rights) filter.rights = state.rights;
    if (state.category) filter.categoryId = state.category;
    if (state.sort !== 'updated') filter.sort = state.sort;
    if (!Object.keys(filter).length) { toast('当前没有可保存的筛选条件'); return; }
    const label = state.category ? categoryPath(catOf(state.category)) : [filter.type && TYPES[filter.type]?.short, filter.status && STATUS.find(x => x[0] === filter.status)?.[1]].filter(Boolean).join(' · ') || '自定义筛选';
    state.shortcuts.push({ id: uid(), label, icon: '◆', kind: 'filter', filter });
    await saveShortcuts();
    toast(`已存为快捷入口「${label}」`);
  };
  $('#reset-filters').onclick = () => {
    state.category = ''; state.status = ''; state.rights = ''; state.type = 'all'; state.sort = 'updated';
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
      const parts = [];
      for (const id of record.assetIds) {
        const meta = assetOf(id);
        const blob = await getBlob(id);
        if (meta && blob) parts.push({ blob, name: meta.name });
      }
      if (!await shareFiles(parts, record.title)) toast('当前浏览器不支持分享附件', 3000, 'error');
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
  $('#category-list').addEventListener('click', event => {
    const add = event.target.closest('[data-add-child]');
    const edit = event.target.closest('[data-edit-category]');
    const del = event.target.closest('[data-delete-category]');
    const quick = event.target.closest('[data-quick-category]');
    if (add) addCategory(add.dataset.addChild);
    if (edit) addCategory(null, edit.dataset.editCategory);
    if (del) deleteCategory(del.dataset.deleteCategory);
    if (quick) makeCategoryShortcut(quick.dataset.quickCategory);
  });
  $('#tag-list').addEventListener('click', event => {
    const edit = event.target.closest('[data-edit-tag]');
    const del = event.target.closest('[data-delete-tag]');
    if (edit) addTag(edit.dataset.editTag);
    if (del) deleteTag(del.dataset.deleteTag);
  });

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
    if (event.target.id === 'share-parts') {
      if (!await shareFiles(state.exportParts, '米仓备份')) toast('当前浏览器不支持系统分享', 3500, 'error');
    }
  });
  $('#import-backup').onclick = () => $('#import-file').click();
  $('#import-file').onchange = event => { if (event.target.files.length) handleImport([...event.target.files]); };
  $('#check-assets').onclick = async () => {
    const result = await checkIntegrity();
    $('#integrity-result').textContent = result.missing.length
      ? `发现 ${result.missing.length} 个缺失附件引用：${result.missing.slice(0, 5).map(m => m.record).join('、')}`
      : `检查完成：${result.records} 条记录、${result.assets} 个附件，没有缺失。`;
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
    item.filter = {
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
  await initDB();
  await loadShortcuts();
  await refresh();
  await setMeta('lastOpenedAt', now());
  registerServiceWorker();
  $('#app-version-line').textContent = `版本 ${APP_VERSION} · 数据格式 v${FORMAT_VERSION} · 离线可用`;
  navigator.storage?.persist?.().catch(() => {});
  const hash = location.hash.replace('#', '');
  if (['library', 'manage', 'data', 'settings'].includes(hash)) switchView(hash);
  else switchView('library');
}

function fillStaticOptions() {
  const statusOptions = STATUS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  const rightsOptions = RIGHTS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  const sortOptions = SORTS.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  $('#status-filter').innerHTML = `<option value="">所有状态</option>${statusOptions}`;
  $('#rights-filter').innerHTML = `<option value="">所有版权</option>${rightsOptions}`;
  $('#status').innerHTML = statusOptions;
  $('#rights').innerHTML = rightsOptions;
  $('#sort').innerHTML = sortOptions;
  $('#sort-setting').innerHTML = sortOptions;
  $('#shortcut-status').innerHTML = `<option value="">不限</option>${statusOptions}`;
  $('#part-size').innerHTML = PART_SIZES.map(([value, label]) => `<option value="${value}" ${value === PART_SIZES[1][0] ? 'selected' : ''}>${label}</option>`).join('');
  const initial = { '#status-filter': state.status, '#rights-filter': state.rights, '#sort': state.sort };
  for (const [sel, value] of Object.entries(initial)) $(sel).value = value;
}

boot().catch(showFatal);
