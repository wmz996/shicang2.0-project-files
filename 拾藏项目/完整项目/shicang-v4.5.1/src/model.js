// 米仓 4.0 · 数据模型与通用工具
export const APP_VERSION = '4.5.1';
export const FORMAT_VERSION = 4;
export const DB_NAME = 'shicang_library';

export const TYPES = {
  image: { label: '图片组', short: '图片', icon: '▧' },
  video: { label: '视频', short: '视频', icon: '▶' },
  web: { label: '网址', short: '网址', icon: '↗' },
  text: { label: '文本', short: '文本', icon: '文' },
};
export const STATUS = [
  ['record', '仅记录'], ['triage', '待整理'], ['archived', '已归档'],
  ['broken', '链接失效'], ['duplicate', '重复'],
];
export const RIGHTS = [
  ['unmarked', '未标注'], ['official', '官方 / 正版'], ['licensed', '已授权'],
  ['unclear', '来源不明'], ['suspected', '疑似盗版'],
];
export const SORTS = [
  ['updated', '最近修改'], ['created', '最近添加'], ['title', '标题'], ['rating', '评分'],
];

export const uid = () => (crypto.randomUUID
  ? crypto.randomUUID()
  : `sc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
export const now = () => new Date().toISOString();
export const today = () => new Date().toISOString().slice(0, 10);

export function cleanText(value, max = 10000) {
  return String(value ?? '').replace(/\u0000/g, '').trim().slice(0, max);
}
export function safeHttpUrl(value) {
  try {
    const raw = String(value ?? '').trim();
    if (!raw) return '';
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch { return ''; }
}
export function normalizeTagList(value) {
  const list = Array.isArray(value) ? value : String(value || '').split(/[,，、\s]+/);
  const out = [];
  for (const item of list) {
    const name = cleanText(item, 80).replace(/^#/, '');
    if (name && !out.some(x => x.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}

export function newRecord(type = 'image') {
  const t = now();
  return {
    id: uid(),
    type: Object.hasOwn(TYPES, type) ? type : 'image',
    title: '',
    author: '',
    source: '',
    categoryId: null,
    tagIds: [],
    note: '',
    links: [],
    assetIds: [],
    coverAssetId: null,
    content: {
      series: '', foundAt: today(), status: 'triage', rating: 0,
      localPath: '', rights: 'unmarked', imageCount: null, videoCount: null,
      quantityNote: '', subjects: [], textContent: '', chapters: [],
    },
    fields: [],
    createdAt: t, updatedAt: t, deletedAt: null, schemaVersion: FORMAT_VERSION,
  };
}

export function normalizeRecord(raw = {}) {
  const base = newRecord(TYPES[raw?.type] ? raw.type : 'web');
  const r = { ...base, ...raw };
  r.id = cleanText(raw.id, 128) || base.id;
  r.type = Object.hasOwn(TYPES, r.type) ? r.type : 'web';
  r.title = cleanText(r.title, 180) || '未命名收藏';
  r.author = cleanText(r.author, 120);
  r.source = cleanText(r.source, 120);
  r.note = cleanText(r.note, 10000);
  r.categoryId = typeof r.categoryId === 'string' && r.categoryId ? r.categoryId : null;
  r.tagIds = [...new Set(Array.isArray(r.tagIds) ? r.tagIds.filter(x => typeof x === 'string') : [])];
  r.assetIds = [...new Set(Array.isArray(r.assetIds) ? r.assetIds.filter(x => typeof x === 'string') : [])];
  r.coverAssetId = typeof r.coverAssetId === 'string' && r.coverAssetId ? r.coverAssetId : (r.assetIds[0] || null);
  const links = Array.isArray(r.links) ? r.links : (r.links ? [r.links] : []);
  r.links = [...new Set(links.map(safeHttpUrl).filter(Boolean))];
  r.content = { ...base.content, ...(r.content && typeof r.content === 'object' ? r.content : {}) };
  const c = r.content;
  c.series = cleanText(c.series, 180);
  c.foundAt = cleanText(c.foundAt, 10);
  c.status = STATUS.some(x => x[0] === c.status) ? c.status : 'record';
  c.rights = RIGHTS.some(x => x[0] === c.rights) ? c.rights : 'unmarked';
  c.rating = Math.max(0, Math.min(5, Math.round(Number(c.rating) || 0)));
  c.localPath = cleanText(c.localPath, 300);
  c.quantityNote = cleanText(c.quantityNote, 120);
  c.imageCount = Number.isFinite(Number(c.imageCount)) && c.imageCount !== '' && c.imageCount !== null ? Math.max(0, Math.round(Number(c.imageCount))) : null;
  c.videoCount = Number.isFinite(Number(c.videoCount)) && c.videoCount !== '' && c.videoCount !== null ? Math.max(0, Math.round(Number(c.videoCount))) : null;
  c.subjects = (Array.isArray(c.subjects) ? c.subjects : normalizeTagList(c.subjects)).map(x => cleanText(x, 80)).filter(Boolean);
  c.textContent = cleanText(c.textContent, 400000);
  c.chapters = (Array.isArray(c.chapters) ? c.chapters : []).map(ch => ({
    title: cleanText(ch?.title, 120) || '未命名章节',
    text: cleanText(ch?.text, 5000000),
  })).filter(ch => ch.text).slice(0, 400);
  r.fields = normalizeFields(r.fields);
  r.createdAt = r.createdAt || base.createdAt;
  r.updatedAt = r.updatedAt || r.createdAt;
  r.deletedAt = r.deletedAt || null;
  r.schemaVersion = FORMAT_VERSION;
  return r;
}


/**
 * 统一保存正文与章节，不因主类型（图片/视频/网址/文本）切换而丢弃文本内容。
 * selectedIndices 为空或没有选中项时，按旧行为保留全部章节。
 */
export function resolveTextPayload(textContent = '', chapters = [], selectedIndices = null) {
  const normalized = (Array.isArray(chapters) ? chapters : []).map(ch => ({
    title: cleanText(ch?.title, 120) || '未命名章节',
    text: cleanText(ch?.text, 5000000),
  })).filter(ch => ch.text);
  const selected = normalized.filter((_, index) =>
    !(selectedIndices instanceof Set) || selectedIndices.has(index));
  const kept = selected.length ? selected : normalized;
  return {
    chapters: kept,
    textContent: kept.length
      ? kept.map(ch => `【${ch.title}】\n${ch.text}`).join('\n\n')
      : cleanText(textContent, 5000000),
  };
}

export function normalizeCategory(raw = {}) {
  return {
    id: cleanText(raw.id, 128) || uid(),
    name: cleanText(raw.name, 80) || '未命名分类',
    parentId: raw.parentId ? String(raw.parentId) : null,
    sortOrder: Number(raw.sortOrder) || 0,
    createdAt: raw.createdAt || now(),
    updatedAt: raw.updatedAt || now(),
  };
}

export function normalizeTag(raw = {}) {
  return {
    id: cleanText(raw.id, 128) || uid(),
    name: cleanText(raw.name, 80) || '未命名标签',
    group: cleanGroupPath(raw.group) || '未分组',
    createdAt: raw.createdAt || now(),
    updatedAt: raw.updatedAt || now(),
  };
}

export function normalizeAsset(raw = {}) {
  return {
    id: cleanText(raw.id, 128) || uid(),
    name: cleanText(raw.name, 240) || 'attachment',
    mime: cleanText(raw.mime, 120) || 'application/octet-stream',
    size: Math.max(0, Number(raw.size) || 0),
    sha256: typeof raw.sha256 === 'string' ? raw.sha256 : null,
    width: Number(raw.width) || null,
    height: Number(raw.height) || null,
    duration: Number(raw.duration) || null,
    hasThumb: Boolean(raw.hasThumb),
    createdAt: raw.createdAt || now(),
  };
}

export function formatSize(n) {
  const v = Number(n) || 0;
  if (v < 1024) return `${v} B`;
  if (v < 1048576) return `${(v / 1024).toFixed(1)} KB`;
  if (v < 1073741824) return `${(v / 1048576).toFixed(1)} MB`;
  return `${(v / 1073741824).toFixed(2)} GB`;
}
export function dateLabel(s) {
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(+d)) return '';
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
}
export function timeLabel(s) {
  if (!s) return '';
  const d = new Date(s);
  if (Number.isNaN(+d)) return '';
  return `${dateLabel(s)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
export const extOf = (name, mime) => {
  const byName = (String(name || '').match(/\.([a-z0-9]{1,8})$/i) || [])[1];
  if (byName) return byName.toLowerCase();
  return ({
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'image/avif': 'avif', 'image/svg+xml': 'svg',
    'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov', 'video/x-matroska': 'mkv',
  })[mime] || 'bin';
};


/** 分组路径统一成 A / B / C 的形式，最多 4 层，避免标签面板失控。 */
export function cleanGroupPath(value) {
  const parts = String(value ?? '').split(/[\/＞>›]+/).map(x => cleanText(x, 40)).filter(Boolean);
  return parts.slice(0, 4).join(' / ');
}
export const groupDepth = group => String(group || '未分组').split(' / ').length;

export const FIELD_TYPES = ['text', 'number', 'date', 'url', 'select'];
const FIELD_MEDIA_TYPES = Object.keys(TYPES);

export const BUILTIN_FIELD_DEFINITIONS = [
  { id: 'builtin:title', name: '标题', type: 'text', storageKey: 'title' },
  { id: 'builtin:type', name: '媒体类型', type: 'select', storageKey: 'type' },
  { id: 'builtin:author', name: '作者 / 创作者', type: 'text', storageKey: 'author' },
  { id: 'builtin:source', name: '来源平台', type: 'text', storageKey: 'source' },
  { id: 'builtin:category', name: '分类', type: 'select', storageKey: 'categoryId' },
  { id: 'builtin:tags', name: '标签', type: 'select', storageKey: 'tagIds' },
  { id: 'builtin:series', name: '系列 / 作品', type: 'text', storageKey: 'content.series' },
  { id: 'builtin:status', name: '状态', type: 'select', storageKey: 'content.status' },
  { id: 'builtin:foundAt', name: '发现日期', type: 'date', storageKey: 'content.foundAt' },
].map(field => ({
  ...field,
  kind: 'builtin',
  appliesTo: [...FIELD_MEDIA_TYPES],
  visible: true,
  filterable: true,
  shortcutEligible: true,
  archived: false,
  required: false,
  order: BUILTIN_FIELD_DEFINITIONS_ORDER(field.id),
  placeholder: '',
  options: [],
  legacyNames: [],
  protected: true,
  customized: false,
}));

function BUILTIN_FIELD_DEFINITIONS_ORDER(id) {
  return ['builtin:title', 'builtin:type', 'builtin:author', 'builtin:source',
    'builtin:category', 'builtin:tags', 'builtin:series', 'builtin:status',
    'builtin:foundAt'].indexOf(id) * 10;
}

function stableLegacyFieldId(name) {
  const value = cleanText(name, 60).normalize('NFKC').toLocaleLowerCase();
  let hash = 14695981039346656037n;
  const mask = (1n << 64n) - 1n;
  for (let i = 0; i < value.length; i++) {
    hash ^= BigInt(value.charCodeAt(i));
    hash = (hash * 1099511628211n) & mask;
  }
  return `legacy-${hash.toString(16).padStart(16, '0')}`;
}

export function normalizeFieldDefinition(raw = {}) {
  const builtin = BUILTIN_FIELD_DEFINITIONS.find(item => item.id === raw?.id);
  const name = cleanText(raw?.name, 60) || builtin?.name || '';
  if (!name) return null;
  const type = builtin?.type || (FIELD_TYPES.includes(raw?.type) ? raw.type : 'text');
  const appliesTo = Array.isArray(raw?.appliesTo)
    ? [...new Set(raw.appliesTo.filter(value => FIELD_MEDIA_TYPES.includes(value)))]
    : [...FIELD_MEDIA_TYPES];
  const options = type === 'select'
    ? [...new Set((Array.isArray(raw?.options) ? raw.options : [])
      .map(value => cleanText(value, 80)).filter(Boolean))].slice(0, 100)
    : [];
  return {
    id: builtin?.id || (String(raw?.id || '').startsWith('builtin:') ? uid() : cleanText(raw?.id, 100) || uid()),
    kind: builtin ? 'builtin' : 'custom',
    name,
    type,
    storageKey: builtin?.storageKey || '',
    appliesTo: appliesTo.length ? appliesTo : [...FIELD_MEDIA_TYPES],
    visible: raw?.visible !== false,
    filterable: raw?.filterable !== false,
    shortcutEligible: raw?.shortcutEligible !== false,
    archived: Boolean(raw?.archived),
    required: Boolean(raw?.required) && !builtin,
    order: Number.isFinite(Number(raw?.order)) ? Number(raw.order) : 100,
    placeholder: cleanText(raw?.placeholder, 120),
    options,
    legacyNames: [...new Set((Array.isArray(raw?.legacyNames) ? raw.legacyNames : [])
      .map(value => cleanText(value, 60)).filter(value => value && value !== name))].slice(0, 30),
    protected: Boolean(builtin),
    customized: Boolean(builtin && raw?.customized),
  };
}

export function normalizeFieldDefinitions(raw = {}) {
  const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.fields) ? raw.fields : []);
  const byId = new Map(BUILTIN_FIELD_DEFINITIONS.map(field => [field.id, normalizeFieldDefinition(field)]));
  for (const item of list) {
    const normalized = normalizeFieldDefinition(item);
    if (normalized) byId.set(normalized.id, normalized);
  }
  return {
    schemaVersion: 1,
    fields: [...byId.values()].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name, 'zh-Hans-CN')),
  };
}

/** 将旧名称建议和记录中出现的字段名迁移为默认文本定义；重复运行结果稳定。 */
export function migrateLegacyFieldDefinitions({ definitions = null, fieldNames = [], records = [] } = {}) {
  const normalized = normalizeFieldDefinitions(definitions || {});
  const fields = [...normalized.fields];
  const known = new Set(fields.flatMap(field => [field.name, ...(field.legacyNames || [])])
    .map(name => cleanText(name, 60).normalize('NFKC').toLocaleLowerCase()));
  const names = [
    ...(Array.isArray(fieldNames) ? fieldNames : []),
    ...(Array.isArray(records) ? records.flatMap(record =>
      Array.isArray(record?.fields) ? record.fields.map(field => field?.name) : []) : []),
  ];
  for (const rawName of names) {
    const name = cleanText(rawName, 60);
    const key = name.normalize('NFKC').toLocaleLowerCase();
    if (!name || known.has(key)) continue;
    fields.push(normalizeFieldDefinition({
      id: stableLegacyFieldId(name),
      name,
      type: 'text',
      appliesTo: [...FIELD_MEDIA_TYPES],
      visible: true,
      filterable: true,
      shortcutEligible: true,
      order: 100 + fields.length,
    }));
    known.add(key);
  }
  return normalizeFieldDefinitions(fields);
}

/** 合并从其他设备导入的模板；本机定义优先，名称冲突不自动合并。 */
export function mergeFieldDefinitions(localRaw, incomingRaw) {
  if (!incomingRaw) {
    return {
      definitions: localRaw ? normalizeFieldDefinitions(localRaw) : null,
      added: 0,
      conflicts: 0,
    };
  }
  const incoming = normalizeFieldDefinitions(incomingRaw);
  if (!localRaw) return { definitions: incoming, added: incoming.fields.length, conflicts: 0 };
  const local = normalizeFieldDefinitions(localRaw);
  const byId = new Map(local.fields.map(field => [field.id, field]));
  const names = new Set(local.fields.flatMap(field => [field.name, ...(field.legacyNames || [])])
    .map(name => name.normalize('NFKC').toLocaleLowerCase()));
  let added = 0, conflicts = 0;
  for (const field of incoming.fields) {
    const sameId = byId.get(field.id);
    if (sameId) {
      if (sameId.kind === 'builtin' && !sameId.customized && field.customized) {
        byId.set(field.id, field);
        continue;
      }
      if (JSON.stringify(sameId) !== JSON.stringify(field)) conflicts += 1;
      continue;
    }
    const fieldNames = [field.name, ...(field.legacyNames || [])]
      .map(name => name.normalize('NFKC').toLocaleLowerCase());
    if (fieldNames.some(name => names.has(name))) {
      conflicts += 1;
      continue;
    }
    byId.set(field.id, field);
    for (const name of fieldNames) names.add(name);
    added += 1;
  }
  return {
    definitions: normalizeFieldDefinitions([...byId.values()]),
    added,
    conflicts,
  };
}

/** 选中记录导出时，只携带这些记录引用到的自定义定义，并保留系统字段。 */
export function selectFieldDefinitionsForRecords(raw, records = []) {
  const definitions = normalizeFieldDefinitions(raw || {});
  const ids = new Set(records.flatMap(record =>
    (record.fields || []).map(field => field.fieldId).filter(Boolean)));
  const names = new Set(records.flatMap(record =>
    (record.fields || []).map(field => field.name).filter(Boolean)));
  return {
    schemaVersion: 1,
    fields: definitions.fields.filter(field =>
      field.kind === 'builtin' || ids.has(field.id) || names.has(field.name)
      || (field.legacyNames || []).some(name => names.has(name))),
  };
}

/** 自定义字段（KeePass 风格的具名值）。永远保留，不随界面模板变化。 */
export function normalizeFields(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    const name = cleanText(raw?.name, 60);
    if (!name) continue;
    out.push({
      ...(typeof raw?.fieldId === 'string' && raw.fieldId ? { fieldId: cleanText(raw.fieldId, 100) } : {}),
      name,
      value: cleanText(raw?.value, 4000),
      type: FIELD_TYPES.includes(raw?.type) ? raw.type : 'text',
    });
  }
  return out.slice(0, 60);
}
