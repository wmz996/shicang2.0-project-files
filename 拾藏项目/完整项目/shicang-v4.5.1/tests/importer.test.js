import test from 'node:test';
import assert from 'node:assert/strict';
import { extractText, splitChapters } from '../src/importer.js';
import { buildZip } from '../src/zip.js';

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

test('EPUB2 封面元数据可提取为独立图片附件', async () => {
  const archive = await buildZip([
    { name: 'META-INF/container.xml', data: '<container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>' },
    { name: 'OPS/book.opf', data: '<package><metadata><dc:title>封面测试</dc:title><meta name="cover" content="cover-image"/></metadata><manifest><item id="cover-image" href="images/cover.jpg" media-type="image/jpeg"/><item id="chapter1" href="text/chapter1.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter1"/></spine></package>' },
    { name: 'OPS/images/cover.jpg', data: new Uint8Array([1, 2, 3, 4, 5]) },
    { name: 'OPS/text/chapter1.xhtml', data: '<html><body><h1>第一章</h1><p>这是一段长度足够的正文，用于验证 EPUB 内容可以正常读取。</p></body></html>' },
  ]);
  Object.defineProperties(archive, { name: { value: 'cover-test.epub' }, type: { value: 'application/epub+zip' } });
  const result = await extractText(archive);
  assert.equal(result.title, '封面测试');
  assert.equal(result.coverName, 'cover.jpg');
  assert.equal(result.coverType, 'image/jpeg');
  assert.equal(result.cover.size, 5);
  assert.equal(result.chapters.length, 1);
});

test('EPUB3 cover-image 属性也可提取封面', async () => {
  const archive = await buildZip([
    { name: 'META-INF/container.xml', data: '<container><rootfiles><rootfile full-path="book.opf"/></rootfiles></container>' },
    { name: 'book.opf', data: '<package><metadata><dc:title>EPUB3</dc:title></metadata><manifest><item id="cover" href="cover.png" media-type="image/png" properties="cover-image"/><item id="chapter1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter1"/></spine></package>' },
    { name: 'cover.png', data: new Uint8Array([9, 8, 7]) },
    { name: 'chapter.xhtml', data: '<html><body><p>这是一段足够长的 EPUB3 正文文本。</p></body></html>' },
  ]);
  Object.defineProperties(archive, { name: { value: 'cover3.epub' }, type: { value: 'application/epub+zip' } });
  const result = await extractText(archive);
  assert.equal(result.coverType, 'image/png');
  assert.equal(result.cover.size, 3);
});
