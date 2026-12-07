// 米仓 4.0 · 备份、导出与导入
import {
  getAll, getAllAssets, getBlob, commitImport, undoImport, replaceStores, putBlobBatches,
  getMeta, setMeta, getAllKeys, putMany, removeMany, deleteBlobs,
} from './db.js';
import {
  APP_VERSION, FORMAT_VERSION, uid, now, normalizeRecord, normalizeAsset,
  normalizeCategory, normalizeTag, normalizeFieldDefinitions, mergeFieldDefinitions,
  safeHttpUrl, extOf, today, formatSize,
} from './model.js';
import { buildZip, readZip, sha256 } from './zip.js';
import { planMerge, pickBlobs, normalizeMode } from './merge.js';
import { takeSnapshot, restoreSnapshot, snapshotInfo } from './safety.js';

const encoder = new TextEncoder();
// 超过这个大小的附件不逐字节算 SHA-256：几百 MB 的视频在手机上算哈希会拖垮页面。
// 导出时只记大小，导入时用「大小一致 + ZIP CRC」兜底，并在报告里说明。
const HASH_LIMIT = 64 * 1024 * 1024;
const jsonBytes = value => encoder.encode(JSON.stringify(value, null, 2));

export const PART_SIZES = [
  [512 * 1024 * 1024, '512 MB'],
  [1024 * 1024 * 1024, '1 GB'],
  [2 * 1024 * 1024 * 1024, '2 GB'],
];
const SINGLE_PART_LIMIT = 2 * 1024 * 1024 * 1024;

async function loadData() {
  const [records, categories, tags, assets, fieldDefinitions] = await Promise.all([
    getAll('records'), getAll('categories'), getAll('tags'), getAllAssets(), getMeta('fieldDefinitions'),
  ]);
  return { records, categories, tags, assets, fieldDefinitions };
}

function fieldDefinitionsForRecords(raw, records) {
  const definitions = normalizeFieldDefinitions(raw || {});
  const ids = new Set((records || []).flatMap(record =>
    (record.fields || []).map(field => field.fieldId).filter(Boolean)));
  const names = new Set((records || []).flatMap(record =>
    (record.fields || []).map(field => field.name).filter(Boolean)));
  return {
    schemaVersion: 1,
    fields: definitions.fields.filter(field =>
      field.kind === 'builtin' || ids.has(field.id) || names.has(field.name)
      || (field.legacyNames || []).some(name => names.has(name))),
  };
}

function referencedAssets(records, assets) {
  const ids = new Set(records.flatMap(r => r.assetIds || []));
  return assets.filter(a => ids.has(a.id));
}

/**
 * 生成分卷备份。每卷都是完整可识别的 ZIP；
 * 第 1 卷带全部 JSON 数据，其余卷只带附件。
 */
export async function exportBackup({ partSize = 1024 * 1024 * 1024, onProgress = () => {} } = {}) {
  const data = await loadData();
  const assets = referencedAssets(data.records, data.assets);
  const backupId = `${today().replace(/-/g, '')}-${uid().slice(0, 6)}`;

  // 先按体积分卷
  const groups = [];
  let current = [];
  let currentSize = 0;
  for (const asset of assets) {
    const size = asset.size || 0;
    if (current.length && currentSize + size > partSize) {
      groups.push(current);
      current = [];
      currentSize = 0;
    }
    current.push(asset);
    currentSize += size;
  }
  groups.push(current);
  if (!groups.length) groups.push([]);
  const totalParts = groups.length;
  const totalBytes = assets.reduce((s, a) => s + (a.size || 0), 0);

  onProgress({ phase: '开始整理', done: 0, total: assets.length, bytes: 0, totalBytes });
  const parts = [];
  let processedBytes = 0;
  let doneCount = 0;

  for (let index = 0; index < totalParts; index++) {
    const group = groups[index];
    const entries = [];
    const assetMeta = [];
    const checksums = {};

    for (const asset of group) {
      const blob = await getBlob(asset.id);
      if (!blob) throw new Error(`附件「${asset.name}」的原始文件缺失，无法完整导出`);
      const hash = asset.sha256 || (blob.size <= HASH_LIMIT ? await sha256(blob) : '');
      const path = `assets/${asset.id}.${extOf(asset.name, asset.mime)}`;
      entries.push({ name: path, data: blob });
      if (hash) checksums[path] = hash;
      const thumb = asset.hasThumb ? await getBlob(`thumb:${asset.id}`) : null;
      if (thumb) entries.push({ name: `thumbs/${asset.id}.jpg`, data: thumb });
      assetMeta.push({
        id: asset.id, name: asset.name, mime: asset.mime, size: blob.size,
        sha256: hash || null, width: asset.width || null, height: asset.height || null,
        hasThumb: Boolean(thumb), createdAt: asset.createdAt,
      });
      processedBytes += blob.size;
      doneCount += 1;
      onProgress({
        phase: `打包第 ${index + 1}/${totalParts} 卷`,
        done: doneCount, total: assets.length, bytes: processedBytes, totalBytes,
      });
    }

    const manifest = {
      format: 'shicang-backup',
      formatVersion: FORMAT_VERSION,
      appVersion: APP_VERSION,
      backupId,
      createdAt: now(),
      scope: 'all',
      counts: {
        records: index === 0 ? data.records.length : 0,
        categories: index === 0 ? data.categories.length : 0,
        tags: index === 0 ? data.tags.length : 0,
        assets: assetMeta.length,
        fieldDefinitions: index === 0 ? (data.fieldDefinitions?.fields?.length || 0) : 0,
      },
      assetBytes: assetMeta.reduce((s, a) => s + a.size, 0),
      part: { index: index + 1, total: totalParts },
    };

    entries.push({ name: 'manifest.json', data: jsonBytes(manifest) });
    entries.push({ name: 'assets.json', data: jsonBytes(assetMeta) });
    entries.push({ name: 'checksums.json', data: jsonBytes(checksums) });
    if (index === 0) {
      entries.push({ name: 'records.csv', data: encoder.encode(recordsCsv(data.records, data.categories, data.tags)) });
      entries.push({ name: 'records.json', data: jsonBytes(data.records) });
      entries.push({ name: 'categories.json', data: jsonBytes(data.categories) });
      entries.push({ name: 'tags.json', data: jsonBytes(data.tags) });
      entries.push({ name: 'field-definitions.json', data: jsonBytes(normalizeFieldDefinitions(data.fieldDefinitions || {})) });
      entries.push({ name: 'README.txt', data: encoder.encode(readmeText(manifest)) });
    }

    onProgress({ phase: `写入第 ${index + 1}/${totalParts} 卷`, done: doneCount, total: assets.length, bytes: processedBytes, totalBytes });
    const blob = await buildZip(entries, p => onProgress({
      phase: `写入第 ${index + 1}/${totalParts} 卷`,
      done: doneCount, total: assets.length, bytes: processedBytes, totalBytes, entry: p,
    }));
    const suffix = totalParts > 1 ? `-第${index + 1}卷共${totalParts}卷` : '';
    parts.push({
      name: `米仓备份-${today()}${suffix}.zip`,
      blob, size: blob.size, index: index + 1, total: totalParts,
    });
  }

  await setMeta('lastBackupAt', now());
  await setMeta('lastBackupParts', totalParts);
  onProgress({ phase: '完成', done: assets.length, total: assets.length, bytes: processedBytes, totalBytes });
  return { parts, backupId, totalParts, totalBytes, recordCount: data.records.length };
}

/** 只导出选中的若干条记录（含附件），用于批量下载。 */
export async function exportRecords(ids, { onProgress = () => {} } = {}) {
  const data = await loadData();
  const idSet = new Set(ids);
  const records = data.records.filter(r => idSet.has(r.id));
  if (!records.length) throw new Error('没有选中任何记录');
  const assets = referencedAssets(records, data.assets);
  const totalBytes = assets.reduce((s, a) => s + (a.size || 0), 0);
  if (totalBytes > SINGLE_PART_LIMIT) {
    throw new Error(`所选记录附件约 ${formatSize(totalBytes)}，超过单包 2GB 上限。请减少选择，或改用「完整备份 · 分卷」。`);
  }
  const catIds = new Set(records.map(r => r.categoryId).filter(Boolean));
  const categories = data.categories.filter(c => catIds.has(c.id) || catIds.has(c.parentId));
  const tagIds = new Set(records.flatMap(r => r.tagIds || []));
  const tags = data.tags.filter(t => tagIds.has(t.id));

  const entries = [];
  const assetMeta = [];
  const checksums = {};
  let processed = 0;
  for (const asset of assets) {
    const blob = await getBlob(asset.id);
    if (!blob) throw new Error(`附件「${asset.name}」缺失`);
    const hash = asset.sha256 || (blob.size <= HASH_LIMIT ? await sha256(blob) : '');
    const path = `assets/${asset.id}.${extOf(asset.name, asset.mime)}`;
    entries.push({ name: path, data: blob });
    if (hash) checksums[path] = hash;
    const thumb = asset.hasThumb ? await getBlob(`thumb:${asset.id}`) : null;
    if (thumb) entries.push({ name: `thumbs/${asset.id}.jpg`, data: thumb });
    assetMeta.push({
      id: asset.id, name: asset.name, mime: asset.mime, size: blob.size,
      sha256: hash || null, width: asset.width || null, height: asset.height || null,
      hasThumb: Boolean(thumb), createdAt: asset.createdAt,
    });
    processed += blob.size;
    onProgress({ phase: '读取附件', done: assetMeta.length, total: assets.length, bytes: processed, totalBytes });
  }

  const manifest = {
    format: 'shicang-backup', formatVersion: FORMAT_VERSION, appVersion: APP_VERSION,
    backupId: `sel-${uid().slice(0, 8)}`, createdAt: now(), scope: 'selection',
    counts: { records: records.length, categories: categories.length, tags: tags.length, assets: assetMeta.length },
    assetBytes: totalBytes, part: { index: 1, total: 1 },
  };
  entries.push({ name: 'manifest.json', data: jsonBytes(manifest) });
  entries.push({ name: 'records.json', data: jsonBytes(records) });
  entries.push({ name: 'categories.json', data: jsonBytes(categories) });
  entries.push({ name: 'tags.json', data: jsonBytes(tags) });
  entries.push({ name: 'field-definitions.json', data: jsonBytes(fieldDefinitionsForRecords(data.fieldDefinitions, records)) });
  entries.push({ name: 'assets.json', data: jsonBytes(assetMeta) });
  entries.push({ name: 'checksums.json', data: jsonBytes(checksums) });
  entries.push({ name: 'README.txt', data: encoder.encode(readmeText(manifest)) });

  const blob = await buildZip(entries, p => onProgress({ phase: '打包', bytes: processed, totalBytes, entry: p }));
  const label = records.length === 1 ? records[0].title.slice(0, 20).replace(/[\\/:*?"<>|]/g, '') : `${records.length}条记录`;
  return { name: `米仓导出-${label}-${today()}.zip`, blob, size: blob.size };
}

/** 仅导出元数据 JSON（不含附件），体积极小，适合快速备份索引。 */
export async function exportJson() {
  const data = await loadData();
  const doc = {
    format: 'shicang-backup-json', formatVersion: FORMAT_VERSION, appVersion: APP_VERSION,
    createdAt: now(), records: data.records, categories: data.categories, tags: data.tags,
    fieldDefinitions: normalizeFieldDefinitions(data.fieldDefinitions || {}),
    assets: data.assets.map(({ ...a }) => a),
  };
  const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
  return { name: `米仓数据-${today()}.json`, blob, size: blob.size };
}

function csvCell(value) {
  const text = String(value ?? '').replace(/\r?\n/g, ' ');
  return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** 给 Excel / Numbers / 其他软件看的纯表格，不依赖米仓也能读。 */
export function recordsCsv(records, categories = [], tags = []) {
  const catName = id => {
    const names = [];
    let node = categories.find(c => c.id === id), guard = 0;
    while (node && guard++ < 32) { names.unshift(node.name); node = categories.find(c => c.id === node.parentId); }
    return names.join(' / ');
  };
  const tagName = id => tags.find(t => t.id === id)?.name || '';
  const head = ['标题', '类型', '作者', '来源', '分类', '标签', '状态', '评分', '版权', '网址', '备注', '自定义字段', '附件数', '创建时间', '修改时间'];
  const rows = records.map(r => [
    r.title, r.type, r.author, r.source, catName(r.categoryId),
    (r.tagIds || []).map(tagName).filter(Boolean).join('、'),
    r.content?.status || '', r.content?.rating || 0, r.content?.rights || '',
    (r.links || []).join(' '), (r.note || '').replace(/\n/g, ' '),
    (r.fields || []).map(f => `${f.name}=${f.value}`).join('; '),
    (r.assetIds || []).length, r.createdAt || '', r.updatedAt || '',
  ].map(csvCell).join(','));
  return `\ufeff${head.join(',')}\n${rows.join('\n')}\n`;
}

function readmeText(manifest) {
  return `米仓备份包
版本 ${manifest.appVersion} · 格式 v${manifest.formatVersion}
创建时间 ${manifest.createdAt}
本卷 ${manifest.part.index} / ${manifest.part.total}

包内包含：
- manifest.json   备份说明与分卷信息
- records.csv     收藏记录表格（仅第 1 卷，Excel 可直接打开）
- records.json    收藏记录（仅第 1 卷）
- categories.json 分类（仅第 1 卷）
- tags.json       标签（仅第 1 卷）
- field-definitions.json 栏目模板（仅第 1 卷）
- assets.json     本卷附件元数据
- checksums.json  附件 SHA-256
- assets/         原始附件

请勿手动修改文件名或 ID。分卷备份需要把所有卷一起导入。
`;
}

function legacyConvert(items, files) {
  const categories = [], tags = [], records = [], assets = [], blobs = new Map();
  const catMap = new Map(), tagMap = new Map();
  const getCat = name => {
    if (!name) return null;
    if (!catMap.has(name)) {
      const c = normalizeCategory({ name });
      catMap.set(name, c);
      categories.push(c);
    }
    return catMap.get(name).id;
  };
  const getTag = (name, group) => {
    const key = `${group}\u0000${name}`;
    if (!tagMap.has(key)) {
      const t = normalizeTag({ name, group: group || '未分组' });
      tagMap.set(key, t);
      tags.push(t);
    }
    return tagMap.get(key).id;
  };
  for (const old of items) {
    const oldType = old.type || 'other';
    const type = oldType === 'image' ? 'image' : oldType === 'video' ? 'video' : oldType === 'text' ? 'text' : 'web';
    const assetIds = [];
    let coverAssetId = null;
    for (const a of old.assets || []) {
      const keys = [
        a.file, a.id ? `images/${a.id}.${extOf(a.name, a.mime)}` : null,
        a.id ? `images/${a.id}.jpg` : null, a.id ? `images/${a.id}.png` : null,
        a.id ? `images/${a.id}.webp` : null,
      ].filter(Boolean);
      let blob = null;
      for (const key of keys) {
        if (files.has(key)) { blob = files.get(key); break; }
      }
      if (!blob) continue;
      const id = uid();
      const mime = a.mime || blob.type || 'image/jpeg';
      const name = a.name || `legacy-${id}.${extOf('', mime)}`;
      const meta = normalizeAsset({ id, name, mime, size: blob.size, blob });
      assets.push(meta);
      blobs.set(id, blob);
      assetIds.push(id);
      if (a.id && a.id === old.coverId) coverAssetId = id;
    }
    const oldTags = Array.isArray(old.tags) ? old.tags : String(old.tags || '').split(/[,，\s]+/).filter(Boolean);
    const tagIds = oldTags.map(t => getTag(t, (old.tagGroups || {})[t] || '未分组'));
    const links = [old.sourceUrl, ...(Array.isArray(old.urls) ? old.urls : [])].map(safeHttpUrl).filter(Boolean);
    const note = [old.notes, old.series ? `系列：${old.series}` : '', old.localPath ? `原记录本地路径：${old.localPath}` : '', old.quantityNote ? `数量备注：${old.quantityNote}` : ''].filter(Boolean).join('\n');
    const oldStatus = old.status === 'inbox' ? 'record' : (['triage', 'archived', 'broken', 'duplicate'].includes(old.status) ? old.status : 'triage');
    const oldRights = old.rights === 'unknown' ? 'unmarked' : old.rights === 'pirated' ? 'suspected' : (['official', 'licensed', 'unclear', 'unmarked', 'suspected'].includes(old.rights) ? old.rights : 'unmarked');
    records.push(normalizeRecord({
      id: old.id || uid(), type, title: old.title || '未命名收藏',
      author: old.creator || old.author || '', source: old.sourceName || old.source || '',
      categoryId: getCat(old.category || ''), tagIds, note, links, assetIds,
      coverAssetId: coverAssetId || assetIds[0] || null,
      createdAt: old.createdAt, updatedAt: old.updatedAt, deletedAt: old.deletedAt || null,
      content: {
        series: old.series || '', foundAt: old.foundAt || '', status: oldStatus,
        rights: oldRights, rating: old.rating || 0,
        imageCount: old.imageCount ?? null, videoCount: old.videoCount ?? null,
        quantityNote: old.quantityNote || '', localPath: old.localPath || '',
        textContent: old.textContent || '', subjects: old.subjects || [],
      },
    }));
  }
  return { records, categories, tags, assets, blobs, legacy: true };
}

async function parseOneZip(file, onProgress) {
  const files = await readZip(file, onProgress);
  if (!files.has('manifest.json')) {
    if (files.has('collection.json')) {
      const old = JSON.parse(await files.get('collection.json').text());
      return { legacyBundle: legacyConvert(old.items || [], files) };
    }
    throw new Error(`「${file.name}」里没有找到 manifest.json，不像米仓备份包`);
  }
  const manifest = JSON.parse(await files.get('manifest.json').text());
  if (manifest.format !== 'shicang-backup') throw new Error(`「${file.name}」不是米仓备份包`);
  const versionGap = Number(manifest.formatVersion) > FORMAT_VERSION;
  // 不再因为「包比程序新」直接拒绝：先尽力导入，未知字段原样保留，最后在报告里提醒。
  const versionNote = versionGap
    ? `备份格式 v${manifest.formatVersion} 比当前程序 v${FORMAT_VERSION} 新，已按兼容模式导入；如有个别字段显示不全，请升级程序后再导一次。`
    : '';
  const partIndex = manifest.part?.index || 1;
  const partTotal = manifest.part?.total || 1;
  let records = [], categories = [], tags = [], fieldDefinitions = null;
  if (partIndex === 1 && files.has('records.json')) {
    records = JSON.parse(await files.get('records.json').text());
    categories = files.has('categories.json') ? JSON.parse(await files.get('categories.json').text()) : [];
    tags = files.has('tags.json') ? JSON.parse(await files.get('tags.json').text()) : [];
    fieldDefinitions = files.has('field-definitions.json')
      ? JSON.parse(await files.get('field-definitions.json').text()) : null;
  }
  const assetMeta = files.has('assets.json') ? JSON.parse(await files.get('assets.json').text()) : [];
  const checksums = files.has('checksums.json') ? JSON.parse(await files.get('checksums.json').text()) : {};
  return { manifest, partIndex, partTotal, records, categories, tags, fieldDefinitions, assetMeta, checksums, files, versionNote: versionGap };
}

export async function prepareImport(fileList, { verify = true, skipAssets = false, mode = 'merge', onProgress = () => {} } = {}) {
  const files = [...fileList];
  if (!files.length) throw new Error('没有选择文件');
  try {
    return await prepareImportInner(files, { verify, skipAssets, mode, onProgress });
  } catch (error) {
    // 把「哪一步失败」讲清楚：读取 / 校验 / 结构。
    const stage = error?.stage || '读取';
    const raw = String(error?.message || error);
    const wrapped = new Error(raw.startsWith(`${stage}失败`) ? raw : `${stage}失败：${raw}`);
    wrapped.stage = stage;
    wrapped.cause = error;
    throw wrapped;
  }
}

// 读文件头：既能确认文件真的可读（安卓上从网盘选的文件常常读不到），
// 也能按内容而不是按后缀判断是 ZIP 还是 JSON。
async function sniffFile(file) {
  let head;
  try {
    head = new Uint8Array(await file.slice(0, 512).arrayBuffer());
  } catch (error) {
    const wrapped = new Error(`读不到「${file.name}」。如果它还在网盘/聊天软件里，请先下载到手机本地再导入；也可能是文件被移动或没有读取权限。`);
    wrapped.stage = '读取';
    wrapped.cause = error;
    throw wrapped;
  }
  const isZip = head[0] === 0x50 && head[1] === 0x4B;
  const text = new TextDecoder().decode(head).replace(/^\uFEFF/, '').trimStart();
  const isJson = !isZip && (text.startsWith('{') || text.startsWith('['));
  return { isZip, isJson, head };
}

async function prepareImportInner(files, { verify, skipAssets, mode, onProgress }) {
  const sniffed = [];
  for (const file of files) sniffed.push(await sniffFile(file));

  // JSON 单文件
  if (files.length === 1 && sniffed[0].isJson) {
    const doc = JSON.parse(await files[0].text());
    let bundle;
    const report = { legacy: false, notes: [], conflicts: [], warnings: [] };
    if (doc.format === 'shicang-backup-json' || Array.isArray(doc.records)) {
      bundle = {
        records: (doc.records || []).map(normalizeRecord),
        categories: (doc.categories || []).map(normalizeCategory),
        tags: (doc.tags || []).map(normalizeTag),
        fieldDefinitions: doc.fieldDefinitions || null,
        assets: [], blobs: new Map(),
      };
      report.notes.push('这是 JSON 数据备份，不包含原始附件；重新导入后可保留记录与元数据。');
    } else if (Array.isArray(doc.items)) {
      bundle = legacyConvert(doc.items, new Map());
      report.legacy = true;
      report.notes.push('识别为旧版 JSON；旧版附件不在 JSON 中，图片和视频无法恢复。');
    } else {
      throw new Error('JSON 数据格式无法识别');
    }
    return reconcile(bundle, report, { mode });
  }

  const parsed = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!sniffed[i].isZip) throw new Error(`「${file.name}」不是 ZIP 备份（文件头不是 PK，可能没有下载完整）`);
    try {
      parsed.push(await parseOneZip(file, p => onProgress({ phase: `读取 ${file.name}`, ...p })));
    } catch (error) {
      error.stage = '读取';
      const signature = `${error?.name || ''} ${error?.message || ''}`;
      if (/NotReadable|could not be read|UPLOAD_FILE_CHANGED|no such file|Failed to fetch/i.test(signature)) {
        const wrapped = new Error(`读不到「${file.name}」的内容。多半是文件还在网盘/聊天软件里没有真正下载到手机，或者选完之后被移动了。请先把 ZIP 复制到「下载」目录，再重新选择。`);
        wrapped.stage = '读取';
        wrapped.cause = error;
        throw wrapped;
      }
      throw error;
    }
  }

  const legacy = parsed.filter(p => p.legacyBundle);
  if (legacy.length) {
    if (parsed.length > 1) throw new Error('旧版备份请单独导入，不要与新版备份混在一起');
    const b = legacy[0].legacyBundle;
    return reconcile(b, {
      legacy: true, conflicts: [], notes: ['识别为旧版收藏索引 ZIP。旧备份中没有打包的文件无法恢复。'], warnings: [],
    }, { mode });
  }

  const first = parsed[0];
  const backupId = first.manifest.backupId || 'unknown';
  const sameBackup = parsed.every(p => (p.manifest.backupId || 'unknown') === backupId);
  if (!sameBackup) throw new Error('选择的多个 ZIP 不属于同一次备份，请只导入同一备份的所有分卷');
  const totalParts = Math.max(...parsed.map(p => p.partTotal));
  if (parsed.length !== totalParts) {
    throw new Error(`这是一套 ${totalParts} 卷的备份，当前只选择了 ${parsed.length} 卷。请把全部分卷一起选中再导入。`);
  }
  const partIndexes = new Set(parsed.map(p => p.partIndex));
  for (let i = 1; i <= totalParts; i++) {
    if (!partIndexes.has(i)) throw new Error(`缺少第 ${i} 卷，无法完整恢复`);
  }
  const head = parsed.find(p => p.partIndex === 1) || first;

  const records = head.records.map(normalizeRecord);
  const categories = head.categories.map(normalizeCategory);
  const tags = head.tags.map(normalizeTag);
  const fieldDefinitions = head.fieldDefinitions || null;
  const assets = [];
  const blobs = new Map();
  const thumbs = new Map();
  const warnings = [];

  let done = 0;
  const totalAssets = parsed.reduce((sum, part) => sum + part.assetMeta.length, 0);
  for (const part of parsed) {
    for (const raw of part.assetMeta) {
      const meta = normalizeAsset(raw);
      const exact = `assets/${meta.id}.${extOf(meta.name, meta.mime)}`;
      const path = part.files.has(exact)
        ? exact
        : (Object.keys(part.checksums).find(k => k.startsWith(`assets/${meta.id}.`))
          || [...part.files.keys()].find(k => k.startsWith(`assets/${meta.id}.`))
          || exact);
      const blob = part.files.get(path);
      if (!blob) {
        warnings.push(`缺少附件文件：${meta.name}`);
        continue;
      }
      if (verify && part.checksums[path] && blob.size <= HASH_LIMIT) {
        onProgress({ phase: `校验 ${meta.name}`, done, total: totalAssets });
        try {
          const actual = await sha256(blob);
          if (actual !== part.checksums[path]) throw new Error(`附件校验失败：${meta.name}（文件可能损坏）`);
        } catch (error) {
          error.stage = '校验';
          throw error;
        }
      } else if (meta.size && Math.abs(blob.size - meta.size) > 1024) {
        warnings.push(`附件大小与记录不一致：${meta.name}（记录 ${formatSize(meta.size)}，实际 ${formatSize(blob.size)}）`);
      } else if (verify && blob.size > HASH_LIMIT) {
        warnings.push(`大附件未逐字节校验，只核对大小：${meta.name}`);
      }
      meta.size = blob.size;
      const thumb = part.files.get(`thumbs/${meta.id}.jpg`);
      if (thumb) { thumbs.set(meta.id, thumb); meta.hasThumb = true; }
      assets.push(meta);
      blobs.set(meta.id, blob);
      done += 1;
      onProgress({ phase: '校验附件', done, total: totalAssets });
    }
  }

  if (parsed.some(p => p.versionNote)) {
    warnings.push('备份格式比当前程序新，已按兼容模式导入；个别新字段可能显示不全，建议升级后再导一次。');
  }

  if (skipAssets) {
    // 「只导入数据」：不写附件，记录保留但会丢失文件引用，用于救急。
    return reconcile({
      records, categories, tags, fieldDefinitions, assets: [], blobs: new Map(), thumbs: new Map(), legacy: false,
    }, {
      legacy: false, conflicts: [],
      notes: ['这次只导入了记录和元数据，图片视频没有导入。', ...warnings],
      warnings,
    }, { mode });
  }
  return reconcile({
    records, categories, tags, fieldDefinitions, assets, blobs, thumbs, legacy: false,
  }, { legacy: false, conflicts: [], notes: warnings, warnings }, { mode });
}

async function reconcile(incoming, report, { mode = 'merge' } = {}) {
  const [currentRecords, currentAssets, currentCats, currentTags, blobKeys] = await Promise.all([
    getAll('records'), getAll('assets'), getAll('categories'), getAll('tags'),
    getAllKeys('blobs').catch(() => []),
  ]);
  const currentBlobIds = new Set(blobKeys.map(key => String(key).startsWith('thumb:') ? String(key).slice(6) : key));
  const plan = planMerge({
    incoming,
    current: { records: currentRecords, assets: currentAssets, categories: currentCats, tags: currentTags },
    currentBlobIds,
    mode,
    uid,
  });
  return {
    bundle: {
      records: plan.records,
      categories: plan.categories,
      tags: plan.tags,
      fieldDefinitions: incoming.fieldDefinitions || null,
      assets: plan.assets,
      blobs: pickBlobs(incoming, plan),
    },
    report: {
      ...report,
      notes: [...(report.notes || []), ...plan.notes],
      conflicts: [...(report.conflicts || []), ...plan.conflicts],
      counts: {
        records: plan.records.length, categories: plan.categories.length,
        tags: plan.tags.length, assets: plan.assets.length,
      },
      skipped: plan.skipped,
      updated: plan.updated,
      mode: plan.mode,
    },
  };
}

// 这些 meta 属于界面偏好，整库恢复时不跟着备份走。
const UI_META_KEYS = ['appearance', 'shortcuts', 'filterGroups', 'fieldNames', 'fieldDefinitions', 'editorBlocks', 'viewPrefs'];

export async function commitPreparedImport(prepared) {
  const mode = normalizeMode(prepared?.report?.mode || prepared?.mode || 'merge');
  const bundle = prepared.bundle;

  // 整库恢复：先拍快照，再清空写入；失败就用快照整体倒回去。
  if (mode === 'replace') {
    try {
      await takeSnapshot('整库恢复前');
    } catch (error) {
      const quota = error?.name === 'QuotaExceededError' || /quota|space/i.test(error?.message || '');
      const wrapped = new Error(quota
        ? '空间不足，没法先保存「导入前现场」，所以不敢做整库恢复。请先导出当前数据或清理大文件，再试一次。'
        : `保存导入前现场失败：${error?.message || error}`);
      wrapped.stage = '写入';
      throw wrapped;
    }
    try {
      // 整库恢复只换「收藏数据」，界面偏好（壁纸、头像、快捷入口、筛选格）要留着，
      // 否则恢复一次备份，用户刚调好的外观和布局就全没了。
      const keepMeta = (await getAll('meta')).filter(row => UI_META_KEYS.includes(row.key));
      const incomingMeta = (Array.isArray(bundle.meta) ? bundle.meta : []).filter(row => row?.key && !UI_META_KEYS.includes(row.key));
      const metaMap = new Map(keepMeta.map(row => [row.key, row]));
      for (const row of incomingMeta) metaMap.set(row.key, row);
      if (bundle.fieldDefinitions) {
        const merged = mergeFieldDefinitions(metaMap.get('fieldDefinitions')?.value, bundle.fieldDefinitions);
        if (merged.definitions) metaMap.set('fieldDefinitions', { key: 'fieldDefinitions', value: merged.definitions });
        if (merged.conflicts) prepared.report.notes.push(`字段模板有 ${merged.conflicts} 项冲突，已保留本机定义；未自动覆盖。`);
      }
      await replaceStores({
        records: bundle.records, categories: bundle.categories, tags: bundle.tags,
        assets: bundle.assets, meta: [...metaMap.values()],
      });
      const blobs = bundle.blobs instanceof Map ? [...bundle.blobs.entries()] : [];
      await putBlobBatches(blobs);
    } catch (error) {
      try {
        await restoreSnapshot();
      } catch (rollbackError) {
        const wrapped = new Error(`整库恢复失败，而且自动回滚也没成功：${rollbackError?.message || rollbackError}。请到「数据维护」里手动回滚上一次导入。`);
        wrapped.stage = '写入';
        throw wrapped;
      }
      const quota = error?.name === 'QuotaExceededError' || /quota/i.test(error?.message || '');
      const wrapped = new Error(quota
        ? '浏览器存储空间不足，写不进去。已经把你原来的数据全部还原，什么都没丢。可以清理回收站后重试，或先「只导入数据」。'
        : `写入失败：${error?.message || error}。已经还原导入前的数据。`);
      wrapped.stage = '写入';
      wrapped.quota = quota;
      throw wrapped;
    }
    return prepared.report;
  }

  let written = null;
  try {
    written = await commitImport(bundle);
  } catch (error) {
    if (written) {
      try { await undoImport(written); } catch { /* 撤回失败时交给「检查与修复」处理 */ }
    }
    const quota = error?.name === 'QuotaExceededError' || /quota/i.test(error?.message || '');
    const wrapped = new Error(quota
      ? '浏览器存储空间不足，写不进去。可以清空回收站、删除不需要的大视频，或先「只导入数据」。'
      : `写入本地数据库失败：${error?.message || error}`);
    wrapped.stage = '写入';
    wrapped.quota = quota;
    throw wrapped;
  }
  if (bundle.fieldDefinitions) {
    try {
      const current = await getMeta('fieldDefinitions');
      const merged = mergeFieldDefinitions(current, bundle.fieldDefinitions);
      if (merged.definitions) await setMeta('fieldDefinitions', merged.definitions);
      if (merged.conflicts) prepared.report.notes.push(`字段模板有 ${merged.conflicts} 项冲突，已保留本机定义；未自动覆盖。`);
    } catch (error) {
      if (written) {
        try { await undoImport(written); } catch { /* 后续检查与修复可定位未撤销的导入项 */ }
      }
      const wrapped = new Error(`字段模板写入失败：${error?.message || error}。本次记录导入已尝试撤销。`);
      wrapped.stage = '写入';
      throw wrapped;
    }
  }
  return prepared.report;
}

// 只读检查：找出「记录指向了不存在的附件」「附件没人引用」「分类父级不存在」
// 「标签引用失效」「附件元数据存在但二进制丢了」。检查与修复分开，修复前要确认。
export async function checkIntegrity() {
  const [records, assets, categories, tags, blobKeys] = await Promise.all([
    getAll('records'), getAllAssets(), getAll('categories'), getAll('tags'), getAllKeys('blobs').catch(() => []),
  ]);
  const assetIds = new Set(assets.map(a => a.id));
  const catIds = new Set(categories.map(c => c.id));
  const tagIds = new Set(tags.map(t => t.id));
  const blobSet = new Set(blobKeys);
  const referenced = new Set();

  const missing = [];
  const badCategory = [];
  const badTags = [];
  const noBlob = [];
  for (const r of records) {
    for (const id of r.assetIds || []) {
      referenced.add(id);
      if (!assetIds.has(id)) missing.push({ record: r.title, assetId: id });
    }
    if (r.categoryId && !catIds.has(r.categoryId)) badCategory.push({ record: r.title, categoryId: r.categoryId });
    for (const id of r.tagIds || []) if (!tagIds.has(id)) badTags.push({ record: r.title, tagId: id });
  }
  for (const a of assets) {
    if (!referenced.has(a.id)) continue;
    if (!blobSet.has(a.id)) noBlob.push({ name: a.name, assetId: a.id });
  }
  const orphanAssets = assets.filter(a => !referenced.has(a.id));
  const orphanBlobs = blobKeys.filter(k => !String(k).startsWith('thumb:') && !assetIds.has(k));
  const orphanThumbs = blobKeys.filter(k => String(k).startsWith('thumb:') && !assetIds.has(String(k).slice(6)));
  const orphanCats = categories.filter(c => c.parentId && !catIds.has(c.parentId));

  const live = records.filter(r => !r.deletedAt);
  const trash = records.filter(r => r.deletedAt);
  const liveIds = new Set(live.flatMap(r => r.assetIds || []));
  const sum = list => list.reduce((total, a) => total + (a.size || 0), 0);
  const typeBytes = { image: 0, video: 0, other: 0, trash: 0 };
  for (const a of assets) {
    if (!liveIds.has(a.id)) { if (trash.length) typeBytes.trash += a.size || 0; continue; }
    if (a.mime.startsWith('image/')) typeBytes.image += a.size || 0;
    else if (a.mime.startsWith('video/')) typeBytes.video += a.size || 0;
    else typeBytes.other += a.size || 0;
  }

  // 孤立碎片以前没算进问题数，导致界面上「有碎片」却同时显示「没有发现问题」，
  // 修复按钮也被禁用。这里全部计入。
  const problems = missing.length + badCategory.length + badTags.length + noBlob.length
    + orphanAssets.length + orphanBlobs.length + orphanThumbs.length + orphanCats.length;
  return {
    records: records.length, live: live.length, trash: trash.length, assets: assets.length,
    missing, badCategory, badTags, noBlob, orphanAssets, orphanBlobs, orphanThumbs, orphanCats,
    typeBytes, problems,
    ok: problems === 0,
  };
}

// 修复：只能做安全动作——清掉悬空引用、把不存在的父级变一级、删掉没人引用的附件与缩略图。
// 不做「补文件」这种做不到的事，所以缺文件只会提示重新导入。
export async function repairIntegrity() {
  // 修复前重新扫一遍，不复用旧报告：扫描之后别的标签页可能新引用了某个附件，
  // 照着旧报告删就会误删。
  const [records, categories, tags, assets, blobKeys] = await Promise.all([
    getAll('records'), getAll('categories'), getAll('tags'), getAllAssets(),
    getAllKeys('blobs').catch(() => []),
  ]);
  const catIds = new Set(categories.map(c => c.id));
  const tagIds = new Set(tags.map(t => t.id));
  const assetIds = new Set(assets.map(a => a.id));
  const blobSet = new Set(blobKeys.map(String));
  const referenced = new Set();

  const patched = [];
  for (const r of records) {
    let changed = false;
    const nextAssets = (r.assetIds || []).filter(id => assetIds.has(id));
    for (const id of nextAssets) referenced.add(id);
    if (nextAssets.length !== (r.assetIds || []).length) { r.assetIds = nextAssets; changed = true; }
    if (r.categoryId && !catIds.has(r.categoryId)) { r.categoryId = null; changed = true; }
    const nextTags = (r.tagIds || []).filter(id => tagIds.has(id));
    if (nextTags.length !== (r.tagIds || []).length) { r.tagIds = nextTags; changed = true; }
    if (r.coverAssetId && !nextAssets.includes(r.coverAssetId)) { r.coverAssetId = nextAssets[0] || null; changed = true; }
    if (changed) { r.updatedAt = new Date().toISOString(); patched.push(r); }
  }
  if (patched.length) await putMany('records', patched);

  const fixedCats = categories.filter(c => c.parentId && !catIds.has(c.parentId)).map(c => ({ ...c, parentId: null }));
  if (fixedCats.length) await putMany('categories', fixedCats);

  const orphanAssets = assets.filter(a => !referenced.has(a.id));
  if (orphanAssets.length) {
    await removeMany('assets', orphanAssets.map(a => a.id));
    await deleteBlobs(orphanAssets.map(a => a.id));
  }

  // 碎片规则只有两条：
  //   1) thumb:xxx 对应的附件元数据不存在；
  //   2) 二进制 xxx 完全没有对应的附件元数据。
  // 附件元数据还在、只是暂时没被引用的，上面已经按孤立附件删掉了。
  const strayKeys = blobKeys.map(String).filter(key => {
    const id = key.startsWith('thumb:') ? key.slice(6) : key;
    return !assetIds.has(id);
  });
  if (strayKeys.length) await deleteBlobs(strayKeys);

  return {
    records: patched.length,
    categories: fixedCats.length,
    assets: orphanAssets.length,
    blobs: strayKeys.length,
  };
}

export async function lastBackupInfo() {
  return { at: await getMeta('lastBackupAt'), parts: await getMeta('lastBackupParts') };
}
