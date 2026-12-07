import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeRecord, newRecord, safeHttpUrl, normalizeTagList, resolveTextPayload,
  normalizeCategory, normalizeTag, formatSize, extOf, TYPES, STATUS,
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
  assert.equal(payload.textContent, '【第二章】\\n二');
});

test('没有章节时保留手工输入的纯文本正文', () => {
  assert.deepEqual(resolveTextPayload('一段纯文本', [], new Set()), {
    chapters: [], textContent: '一段纯文本',
  });
});
