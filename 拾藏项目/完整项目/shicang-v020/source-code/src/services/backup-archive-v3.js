import { validateBackupBundle } from './backup-validation.js';

const jsonText = value => JSON.stringify(value, null, 2);

function assetMetadata(asset) {
  const { blob, thumbnailBlob, ...metadata } = asset;
  return { ...metadata, hasBlob: blob instanceof Blob, hasThumbnailBlob: thumbnailBlob instanceof Blob };
}

/**
 * Write a v3 backup directly to a zip.js writer.
 * The caller supplies a WritableStream or split-writer generator; this function
 * never aggregates attachment bytes into a single ArrayBuffer or ZIP Blob.
 */
export async function writeBackupArchiveV3(bundle, {
  zip = globalThis.zip,
  writer,
  onProgress = () => {},
  createdAt = new Date().toISOString()
} = {}) {
  if (!zip?.ZipWriter || !zip?.TextReader || !zip?.BlobReader) {
    throw new Error('ZIP64 引擎未加载，请刷新页面后重试');
  }
  if (!writer) throw new Error('缺少 ZIP 输出流，未开始导出');
  const counts = validateBackupBundle(bundle, { requireAssetBlobs: true });
  const assets = bundle.assets || [];
  const manifest = {
    format: 'micang-backup',
    formatVersion: 3,
    appVersion: '0.3.0',
    createdAt,
    counts: {
      records: counts.records,
      assets: counts.assets,
      categories: counts.categories,
      tags: counts.tags,
      fieldDefinitions: counts.counts.fieldDefinitions,
      savedViews: counts.counts.savedViews
    },
    storage: 'zip64-stream'
  };
  const zipWriter = new zip.ZipWriter(writer, { zip64: true, bufferedWrite: false });
  const documents = [
      ['manifest.json', manifest],
      ['records.json', bundle.records || []],
      ['categories.json', bundle.categories || []],
      ['tags.json', bundle.tags || []],
      ['field-definitions.json', bundle.fieldDefinitions || []],
      ['saved-views.json', bundle.savedViews || []],
      ['meta.json', bundle.meta || []],
      ['sync-meta.json', bundle.syncMeta || []],
      ['assets.json', assets.map(assetMetadata)]
    ];
  for (const [name, value] of documents) {
      await zipWriter.add(name, new zip.TextReader(jsonText(value)));
    }
  for (let index = 0; index < assets.length; index++) {
      const asset = assets[index];
      await zipWriter.add(`assets/${asset.id}.blob`, new zip.BlobReader(asset.blob), { level: 0 });
      if (asset.thumbnailBlob instanceof Blob) {
        await zipWriter.add(`assets/${asset.id}.thumbnail.jpg`, new zip.BlobReader(asset.thumbnailBlob), { level: 0 });
      }
      onProgress({ phase: 'assets', done: index + 1, total: assets.length });
    }
  onProgress({ phase: 'finalizing', done: 0, total: 1 });
  const result = await zipWriter.close();
  onProgress({ phase: 'finalizing', done: 1, total: 1 });
  return result;
}

export function serializeBackupManifestV3(bundle, createdAt = new Date().toISOString()) {
  const counts = validateBackupBundle(bundle, { requireAssetBlobs: true });
  return {
    format: 'micang-backup',
    formatVersion: 3,
    createdAt,
    counts: {
      records: counts.records,
      assets: counts.assets,
      categories: counts.categories,
      tags: counts.tags,
      fieldDefinitions: counts.counts.fieldDefinitions,
      savedViews: counts.counts.savedViews
    },
    storage: 'zip64-stream'
  };
}


function safeEntryName(name) {
  return typeof name === 'string' && !name.startsWith('/') && !name.includes('\\\\') &&
    !name.split('/').includes('..') && !name.split('/').includes('');
}

async function readJsonEntry(entry, zip) {
  if (!entry) throw new Error('备份缺少必要数据文件');
  return JSON.parse(await entry.getData(new zip.TextWriter()));
}

/**
 * Read a v3 archive from one File/Blob reader or an ordered list of split-volume readers.
 * Each attachment is streamed by zip.js into a BlobWriter; the complete archive is
 * never concatenated into one ArrayBuffer.
 */
export async function readBackupArchiveV3(readers, {
  zip = globalThis.zip,
  onProgress = () => {}
} = {}) {
  if (!zip?.ZipReader || !zip?.TextWriter || !zip?.BlobWriter) {
    throw new Error('ZIP64 引擎未加载，请刷新页面后重试');
  }
  const reader = Array.isArray(readers)
    ? new zip.ZipReader(new zip.SplitDataReader(readers))
    : new zip.ZipReader(readers);
  try {
    const entries = await reader.getEntries();
    const byName = new Map();
    for (const entry of entries) {
      if (!safeEntryName(entry.filename)) throw new Error('备份包含不安全的文件路径');
      if (byName.has(entry.filename)) throw new Error(`备份包含重复文件：${entry.filename}`);
      byName.set(entry.filename, entry);
    }
    const manifest = await readJsonEntry(byName.get('manifest.json'), zip);
    if (manifest.format !== 'micang-backup' || manifest.formatVersion !== 3) {
      throw new Error('备份格式或版本不受支持');
    }
    const [records,categories,tags,fieldDefinitions,savedViews,meta,syncMeta,assetRows] = await Promise.all([
      readJsonEntry(byName.get('records.json'),zip),
      readJsonEntry(byName.get('categories.json'),zip),
      readJsonEntry(byName.get('tags.json'),zip),
      readJsonEntry(byName.get('field-definitions.json'),zip),
      readJsonEntry(byName.get('saved-views.json'),zip),
      readJsonEntry(byName.get('meta.json'),zip),
      readJsonEntry(byName.get('sync-meta.json'),zip),
      readJsonEntry(byName.get('assets.json'),zip)
    ]);
    if (!Array.isArray(assetRows)) throw new Error('备份附件索引格式无效');
    const assets = [];
    for (let index=0; index<assetRows.length; index++) {
      const row = assetRows[index];
      const blobEntry = byName.get(`assets/${row.id}.blob`);
      if (!blobEntry) throw new Error(`备份缺少附件文件：${row.name || row.id}`);
      const blob = await blobEntry.getData(new zip.BlobWriter(row.mime || 'application/octet-stream'));
      let thumbnailBlob = null;
      const thumbnailEntry = byName.get(`assets/${row.id}.thumbnail.jpg`);
      if (thumbnailEntry) thumbnailBlob = await thumbnailEntry.getData(new zip.BlobWriter('image/jpeg'));
      const { hasBlob, hasThumbnailBlob, ...metadata } = row;
      assets.push({ ...metadata, blob, size: blob.size, ...(thumbnailBlob ? { thumbnailBlob } : {}) });
      onProgress({ phase:'assets',done:index+1,total:assetRows.length });
    }
    const bundle = {records,categories,tags,fieldDefinitions,savedViews,meta,syncMeta,assets};
    const actual = validateBackupBundle(bundle,{requireAssetBlobs:true});
    for (const key of ['records','assets','categories','tags','fieldDefinitions','savedViews']) {
      if (manifest.counts?.[key] !== actual.counts[key]) {
        throw new Error(`备份数量校验失败：${key}`);
      }
    }
    return { bundle, manifest };
  } finally {
    await reader.close();
  }
}
