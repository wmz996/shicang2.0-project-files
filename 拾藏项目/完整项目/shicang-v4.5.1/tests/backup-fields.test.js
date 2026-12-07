import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fieldDefinitionsForBackup,
  parseBackupPart,
} from '../src/backup.js';
import { normalizeFieldDefinitions } from '../src/model.js';
import { buildZip } from '../src/zip.js';

const json = value => new TextEncoder().encode(JSON.stringify(value));
const manifest = (part = { index: 1, total: 1 }) => ({
  format: 'shicang-backup',
  formatVersion: 4,
  appVersion: '4.5.1',
  backupId: 'backup-template-test',
  createdAt: '2026-12-07T00:00:00.000Z',
  scope: 'all',
  counts: { records: 1, categories: 0, tags: 0, assets: 0 },
  assetBytes: 0,
  part,
});

async function zipFile(entries, name = 'backup-test.zip') {
  const blob = await buildZip(entries.map(([entryName, value]) => ({
    name: entryName,
    data: value instanceof Uint8Array ? value : json(value),
  })));
  Object.defineProperty(blob, 'name', { value: name });
  return blob;
}

const definitions = normalizeFieldDefinitions({
  fields: [
    { id: 'custom:publisher', name: '出版方', type: 'text' },
    { id: 'custom:unused', name: '未引用栏目', type: 'number' },
  ],
});

test('完整备份字段定义序列化保留系统栏目与全部自定义栏目', () => {
  const result = fieldDefinitionsForBackup(definitions);
  assert.deepEqual(result, definitions);
  assert.ok(result.fields.some(field => field.id === 'builtin:title'));
  assert.ok(result.fields.some(field => field.id === 'custom:unused'));
});

test('所选记录备份只携带引用到的自定义栏目并保留系统栏目', () => {
  const selected = fieldDefinitionsForBackup(definitions, [{
    fields: [{ fieldId: 'custom:publisher', name: '出版方', value: '示例出版机构', type: 'text' }],
  }]);
  assert.ok(selected.fields.some(field => field.id === 'builtin:title'));
  assert.ok(selected.fields.some(field => field.id === 'custom:publisher'));
  assert.equal(selected.fields.some(field => field.id === 'custom:unused'), false);
});

test('新版 ZIP 第一卷可读取字段模板定义', async () => {
  const expected = fieldDefinitionsForBackup(definitions);
  const file = await zipFile([
    ['manifest.json', manifest()],
    ['records.json', [{ id: 'record-1', title: '测试记录', fields: [] }]],
    ['categories.json', []],
    ['tags.json', []],
    ['field-definitions.json', expected],
    ['assets.json', []],
    ['checksums.json', {}],
  ]);
  const parsed = await parseBackupPart(file);
  assert.deepEqual(parsed.fieldDefinitions, expected);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.partIndex, 1);
});

test('旧版 ZIP 缺少字段模板文件时保持兼容并返回 null', async () => {
  const file = await zipFile([
    ['manifest.json', manifest()],
    ['records.json', [{ id: 'legacy-1', title: '旧记录', fields: [] }]],
    ['categories.json', []],
    ['tags.json', []],
    ['assets.json', []],
    ['checksums.json', {}],
  ]);
  const parsed = await parseBackupPart(file);
  assert.equal(parsed.fieldDefinitions, null);
  assert.equal(parsed.records[0].id, 'legacy-1');
});

test('分卷第二卷不伪造记录或字段模板定义', async () => {
  const file = await zipFile([
    ['manifest.json', manifest({ index: 2, total: 2 })],
    ['assets.json', []],
    ['checksums.json', {}],
  ], 'backup-part-2.zip');
  const parsed = await parseBackupPart(file);
  assert.deepEqual(parsed.records, []);
  assert.equal(parsed.fieldDefinitions, null);
  assert.equal(parsed.partIndex, 2);
});

test('字段模板 JSON 损坏时拒绝读取，不静默丢弃', async () => {
  const file = await zipFile([
    ['manifest.json', manifest()],
    ['records.json', []],
    ['field-definitions.json', new TextEncoder().encode('{broken')],
    ['assets.json', []],
    ['checksums.json', {}],
  ]);
  await assert.rejects(() => parseBackupPart(file));
});
