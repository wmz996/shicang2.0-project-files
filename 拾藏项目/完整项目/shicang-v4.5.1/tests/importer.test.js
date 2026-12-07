import test from 'node:test';
import assert from 'node:assert/strict';
import { splitChapters } from '../src/importer.js';

test('显式章节标题可拆分', () => {
  const body = '这是章节正文，包含足够的叙述内容，用来验证章节识别。'.repeat(5);
  const chapters = splitChapters(['第1章 开始', body, '第2章 继续', body].join('\n'));
  assert.equal(chapters.length, 2);
  assert.match(chapters[0].title, /第1章/);
});
test('普通编号清单不会被误识别为章节', () => {
  const source = Array.from({length: 12}, (_, i) => (i + 1) + '. 清单项目' + (i + 1)).join('\n');
  assert.deepEqual(splitChapters(source), []);
});
test('连续数字章节且正文足够长时可识别', () => {
  const body = '这一章包含足够长的连续正文，叙述内容不会只是短清单项目。'.repeat(12);
  const source = [1,2,3].map(n => n + '. 第' + n + '节\n' + body).join('\n\n');
  assert.equal(splitChapters(source).length, 3);
});
test('没有章节结构的文章保持整篇文本', () => {
  assert.deepEqual(splitChapters('这是一篇普通文章。'.repeat(30)), []);
});
