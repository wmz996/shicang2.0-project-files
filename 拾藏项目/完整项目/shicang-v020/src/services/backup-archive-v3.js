import { validateBackupBundle } from './backup-validation.js';

const encoder = new TextEncoder();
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
  try {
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
  } catch (error) {
    try { await zipWriter.close(); } catch {}
    throw error;
  }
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
