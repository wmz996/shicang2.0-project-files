const STORES = ['records','assets','categories','tags','fieldDefinitions','savedViews','meta','syncMeta'];

function indexUnique(rows, store, keyField = 'id') {
  const map = new Map();
  for (const row of rows) {
    const key = row?.[keyField];
    if (!row || typeof key !== 'string' || !key) throw new Error(`备份中的 ${store} 存在无效 ${keyField}`);
    if (map.has(key)) throw new Error(`备份中的 ${store} 存在重复 ${keyField}：${key}`);
    map.set(key, row);
  }
  return map;
}

/** Validate cross-store references before a backup is allowed into a staging database. */
export function validateBackupBundle(bundle, { requireAssetBlobs = true } = {}) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) throw new Error('备份数据结构无效');
  for (const key of Object.keys(bundle)) {
    if (!STORES.includes(key)) throw new Error(`备份包含未知数据表：${key}`);
    if (!Array.isArray(bundle[key])) throw new Error(`备份数据表格式无效：${key}`);
  }
  const rows = Object.fromEntries(STORES.map(name => [name, bundle[name] || []]));
  const records = indexUnique(rows.records, 'records');
  const assets = indexUnique(rows.assets, 'assets');
  const categories = indexUnique(rows.categories, 'categories');
  const tags = indexUnique(rows.tags, 'tags');
  indexUnique(rows.fieldDefinitions, 'fieldDefinitions');
  indexUnique(rows.savedViews, 'savedViews');
  indexUnique(rows.meta, 'meta', 'key');
  indexUnique(rows.syncMeta, 'syncMeta', 'key');

  for (const category of categories.values()) {
    if (category.parentId && !categories.has(category.parentId)) {
      throw new Error(`分类「${category.name || category.id}」引用了不存在的上级分类`);
    }
    const seen = new Set([category.id]);
    let parentId = category.parentId;
    while (parentId) {
      if (seen.has(parentId)) throw new Error('备份中的分类存在循环引用');
      seen.add(parentId);
      parentId = categories.get(parentId)?.parentId || null;
    }
  }

  for (const record of records.values()) {
    if (record.categoryId && !categories.has(record.categoryId)) {
      throw new Error(`收藏「${record.title || record.id}」引用了不存在的分类`);
    }
    for (const id of record.tagIds || []) if (!tags.has(id)) {
      throw new Error(`收藏「${record.title || record.id}」引用了不存在的标签：${id}`);
    }
    const linked = new Set(record.assetIds || []);
    for (const id of linked) if (!assets.has(id)) {
      throw new Error(`收藏「${record.title || record.id}」引用了不存在的附件：${id}`);
    }
    if (record.coverAssetId && (!assets.has(record.coverAssetId) || !linked.has(record.coverAssetId))) {
      throw new Error(`收藏「${record.title || record.id}」的封面附件引用无效`);
    }
  }

  for (const asset of assets.values()) {
    if (asset.thumbnailAssetId) {
      if (asset.thumbnailAssetId === asset.id) throw new Error(`附件「${asset.name || asset.id}」不能把自身设为缩略图`);
      const thumbnail = assets.get(asset.thumbnailAssetId);
      if (!thumbnail) throw new Error(`附件「${asset.name || asset.id}」引用了不存在的独立缩略图`);
      if (!String(thumbnail.mime || '').startsWith('image/')) throw new Error(`附件「${asset.name || asset.id}」的独立缩略图不是图片`);
    }
    if (requireAssetBlobs && !(asset.blob instanceof Blob)) {
      throw new Error(`附件「${asset.name || asset.id}」缺少原始文件数据`);
    }
  }

  return {
    counts: Object.fromEntries(STORES.map(name => [name, rows[name].length])),
    records: records.size,
    assets: assets.size,
    categories: categories.size,
    tags: tags.size
  };
}
