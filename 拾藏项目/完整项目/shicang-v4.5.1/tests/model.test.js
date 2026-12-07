import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRecord, newRecord, safeHttpUrl, normalizeTagList, resolveTextPayload,
  normalizeCategory, normalizeTag, formatSize, extOf, TYPES, STATUS,
  normalizeFields, normalizeFieldDefinitions, migrateLegacyFieldDefinitions, mergeFieldDefinitions,
  selectFieldDefinitionsForRecords,
} from '../src/model.js';

test('newRecord 提供完整默认字段', () => {
  const record = newRecord('image');
  assert.equal(record.type, 'image');
  assert.equal(record.content.status, 'triage');
  assert.equal(record.content.rating, 0);
  assert.deepEqual(record.assetIds, []);
  assert.equal(record.deletedAt, null);
  assert.ok(record.id);
});

test('normalizeRecord 修正非法类型并补齐字段', () => {
  const record = normalizeRecord({ type: 'unknown', title: '  测试  ', content: { rating: 9 } });
  assert.equal(record.type, 'web');
  assert.equal(record.title, '测试');
  assert.equal(record.content.rating, 5);
  assert.equal(record.content.status, 'triage');
  assert.ok(STATUS.some(x => x[0] === record.content.status));
});

test('normalizeRecord 过滤重复与非法 ID，保留封面', () => {
  const record = normalizeRecord({
    tagIds: ['a', 'a', 3], assetIds: ['x', 'x', null],
    coverAssetId: 'x', links: ['https://example.com', 'javascript:alert(1)', 'ftp://x'],
  });
  assert.deepEqual(record.tagIds, ['a']);
  assert.deepEqual(record.assetIds, ['x']);
  assert.equal(record.coverAssetId, 'x');
  assert.deepEqual(record.links, ['https://example.com/']);
});

test('safeHttpUrl 只允许 http/https', () => {
  assert.equal(safeHttpUrl('https://a.com/x'), 'https://a.com/x');
  assert.equal(safeHttpUrl('http://a.com'), 'http://a.com/');
  assert.equal(safeHttpUrl('javascript:alert(1)'), '');
  assert.equal(safeHttpUrl('data:text/html,x'), '');
  assert.equal(safeHttpUrl(''), '');
});

test('normalizeTagList 去重、去 # 与空白', () => {
  assert.deepEqual(normalizeTagList('#汉服, 摄影  汉服、参考'), ['汉服', '摄影', '参考']);
});

test('分类与标签默认值', () => {
  const category = normalizeCategory({ name: '摄影' });
  assert.equal(category.name, '摄影');
  assert.equal(category.parentId, null);
  const tag = normalizeTag({ name: '汉服', group: '' });
  assert.equal(tag.group, '未分组');
});

test('formatSize 与扩展名', () => {
  assert.equal(formatSize(512), '512 B');
  assert.equal(formatSize(2048), '2.0 KB');
  assert.ok(formatSize(5 * 1024 * 1024).endsWith('MB'));
  assert.equal(extOf('a.png', 'image/png'), 'png');
  assert.equal(extOf('video', 'video/mp4'), 'mp4');
  assert.equal(extOf('x', 'application/octet-stream'), 'bin');
});

test('媒体类型集合稳定', () => {
  assert.deepEqual(Object.keys(TYPES).sort(), ['image', 'text', 'video', 'web']);
});

test('混合内容记录切换主类型时保留图片/视频附件、网址、正文与章节', () => {
  const textPayload = resolveTextPayload('', [
    { title: '第一章', text: '章节一正文' },
    { title: '第二章', text: '章节二正文' },
  ]);
  for (const type of Object.keys(TYPES)) {
    const record = normalizeRecord({
      type,
      assetIds: ['image-1', 'video-1'],
      coverAssetId: 'image-1',
      links: ['https://example.com/source'],
      content: { ...textPayload },
    });
    assert.deepEqual(record.assetIds, ['image-1', 'video-1']);
    assert.deepEqual(record.links, ['https://example.com/source']);
    assert.equal(record.content.chapters.length, 2);
    assert.match(record.content.textContent, /第一章/);
    assert.match(record.content.textContent, /第二章/);
  }
});

test('章节筛选后保存只保留所选章节，主类型切换不影响章节结构', () => {
  const payload = resolveTextPayload('忽略的正文', [
    { title: '第一章', text: '一' },
    { title: '第二章', text: '二' },
  ], new Set([1]));
  assert.deepEqual(payload.chapters, [{ title: '第二章', text: '二' }]);
  assert.equal(payload.textContent, '【第二章】\n二');
});

test('没有章节时保留手工输入的纯文本正文', () => {
  assert.deepEqual(resolveTextPayload('一段纯文本', [], new Set()), {
    chapters: [], textContent: '一段纯文本',
  });
});


test('字段模板规范化补齐受保护的系统字段并校验类型与媒体范围', () => {
  const definitions = normalizeFieldDefinitions({
    schemaVersion: 1,
    fields: [{
      id: 'custom:rating-note',
      name: '整理备注',
      type: 'unknown',
      appliesTo: ['image', 'invalid', 'video'],
      visible: false,
      filterable: true,
      shortcutEligible: false,
      options: ['无效选项'],
    }],
  });
  const author = definitions.fields.find(field => field.id === 'builtin:author');
  const custom = definitions.fields.find(field => field.id === 'custom:rating-note');
  assert.equal(author.kind, 'builtin');
  assert.equal(author.protected, true);
  assert.equal(custom.type, 'text');
  assert.deepEqual(custom.appliesTo, ['image', 'video']);
  assert.equal(custom.visible, false);
  assert.equal(custom.filterable, true);
  assert.equal(custom.shortcutEligible, false);
  assert.deepEqual(custom.options, []);
});

test('旧字段名称与记录字段值可迁移为稳定的默认定义', () => {
  const input = {
    fieldNames: ['出版社', 'ISBN'],
    records: [
      { fields: [{ name: '出版社', value: '示例出版社' }, { name: '摄影师', value: '甲' }] },
      { fields: [{ name: 'ISBN', value: '9780000000000' }] },
    ],
  };
  const first = migrateLegacyFieldDefinitions(input);
  const second = migrateLegacyFieldDefinitions(input);
  const pick = result => result.fields
    .filter(field => field.kind === 'custom')
    .map(({ id, name, type }) => ({ id, name, type }))
    .sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(pick(first), pick(second));
  assert.deepEqual(pick(first).map(field => field.name).sort(), ['ISBN', '摄影师', '出版社'].sort());
  assert.ok(pick(first).every(field => field.type === 'text'));
});

test('字段模板迁移会保留已有定义、别名与停用状态', () => {
  const result = migrateLegacyFieldDefinitions({
    definitions: {
      fields: [{
        id: 'field-author',
        name: '创作者',
        legacyNames: ['作者'],
        type: 'text',
        archived: true,
        visible: false,
      }],
    },
    fieldNames: ['作者', '出版社'],
    records: [{ fields: [{ name: '作者', value: '甲' }] }],
  });
  const author = result.fields.find(field => field.id === 'field-author');
  assert.equal(author.name, '创作者');
  assert.deepEqual(author.legacyNames, ['作者']);
  assert.equal(author.archived, true);
  assert.equal(author.visible, false);
  assert.equal(result.fields.filter(field => field.kind === 'custom' && field.name === '作者').length, 0);
  assert.ok(result.fields.some(field => field.kind === 'custom' && field.name === '出版社'));
});

test('记录字段规范化保留稳定字段 ID 并兼容旧字段', () => {
  assert.deepEqual(normalizeFields([
    { fieldId: 'field-1', name: '作者', value: '甲', type: 'text' },
    { name: '旧字段', value: '旧值', type: 'text' },
  ]), [
    { fieldId: 'field-1', name: '作者', value: '甲', type: 'text' },
    { name: '旧字段', value: '旧值', type: 'text' },
  ]);
});


test('模板合并保留本机定义、添加新栏目并报告 ID 或名称冲突', () => {
  const merged = mergeFieldDefinitions(
    { fields: [{ id: 'field-author', name: '作者栏', type: 'text' }] },
    { fields: [
      { id: 'field-author', name: '作者栏目新名', type: 'text' },
      { id: 'field-source', name: '来源备注', type: 'text' },
      { id: 'field-duplicate', name: '作者栏', type: 'text' },
    ] },
  );
  assert.equal(merged.added, 1);
  assert.equal(merged.conflicts, 2);
  assert.equal(merged.definitions.fields.find(field => field.id === 'field-author').name, '作者栏');
  assert.ok(merged.definitions.fields.some(field => field.id === 'field-source'));
  assert.equal(merged.definitions.fields.some(field => field.id === 'field-duplicate'), false);
});


test('所选记录导出只携带被引用的自定义栏目和全部系统栏目', () => {
  const selected = selectFieldDefinitionsForRecords({
    fields: [
      { id: 'field-publisher', name: '出版社', type: 'text' },
      { id: 'field-isbn', name: 'ISBN', type: 'text' },
      { id: 'field-author', name: '作者备注', type: 'text' },
    ],
  }, [
    { fields: [{ fieldId: 'field-publisher', name: '出版社', value: '示例出版社' }] },
    { fields: [{ name: 'ISBN', value: '9780000000000' }] },
  ]);
  const customNames = selected.fields.filter(field => field.kind === 'custom').map(field => field.name).sort();
  assert.deepEqual(customNames, ['ISBN', '出版社']);
  assert.ok(selected.fields.some(field => field.id === 'builtin:author'));
  assert.equal(selected.fields.some(field => field.id === 'field-author'), false);
});


test('合并模板时可把新设备尚未自定义的系统字段偏好带过来', () => {
  const defaults = normalizeFieldDefinitions({});
  const incoming = normalizeFieldDefinitions({
    fields: [{ id: 'builtin:author', name: '创作者', customized: true, visible: false, filterable: false }],
  });
  const merged = mergeFieldDefinitions(defaults, incoming);
  const author = merged.definitions.fields.find(field => field.id === 'builtin:author');
  assert.equal(author.name, '创作者');
  assert.equal(author.visible, false);
  assert.equal(author.filterable, false);
  assert.equal(author.customized, true);
  assert.equal(merged.conflicts, 0);
});
