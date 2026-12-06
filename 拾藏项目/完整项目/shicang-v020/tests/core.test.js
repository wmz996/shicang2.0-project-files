import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRecord, normalizeCategory, normalizeTag, safeHttpUrl, TYPES, categoryPath, categoryDescendantIds, canMoveCategory } from '../src/model.js';
import { zipStore, unzip } from '../src/backup.js';

globalThis.window = globalThis;

test('record normalization keeps stable id and valid type', () => {
  const r = normalizeRecord({ id:'record-1', type:'image', title:'  示例  ', links:['https://example.com','javascript:alert(1)'], tagIds:['a','a'] });
  assert.equal(r.id, 'record-1');
  assert.equal(r.title, '示例');
  assert.equal(r.type, 'image');
  assert.deepEqual(r.links, ['https://example.com/']);
  assert.deepEqual(r.tagIds, ['a']);
  assert.equal(r.schemaVersion, 2);
});

test('unsupported type is normalized to web and unsafe protocols are rejected', () => {
  assert.equal(normalizeRecord({type:'audio'}).type, 'web');
  assert.equal(safeHttpUrl('javascript:alert(1)'), '');
  assert.equal(safeHttpUrl('file:///etc/passwd'), '');
  assert.ok(TYPES.video);
  assert.ok(TYPES.text);
  assert.equal(normalizeRecord({type:'text'}).type, 'text');
});

test('category and tag entities receive ids and defaults', () => {
  const c = normalizeCategory({name:'分类'});
  const t = normalizeTag({name:'标签'});
  assert.ok(c.id && t.id);
  assert.equal(t.group, '未分组');
  const child = normalizeCategory({name:'子分类', parentId:c.id});
  assert.equal(child.parentId, c.id);
});

test('ZIP store round-trips UTF-8 names and binary payloads', async () => {
  const payload = new Uint8Array([0,1,2,127,128,254,255]);
  const zip = zipStore([{name:'manifest.json',bytes:new TextEncoder().encode('{"ok":true}')},{name:'assets/图片.bin',bytes:payload}]);
  const files = await unzip(await zip.arrayBuffer());
  assert.equal(new TextDecoder().decode(files.get('manifest.json')), '{"ok":true}');
  assert.deepEqual([...files.get('assets/图片.bin')], [...payload]);
});

test('ZIP parser rejects path traversal', async () => {
  const zip = zipStore([{name:'../evil.txt',bytes:new Uint8Array([1])}]);
  await assert.rejects(async () => unzip(await zip.arrayBuffer()), /不安全路径/);
});

test('category paths and descendant filters support arbitrary depth', () => {
  const tree = [
    {id:'a',name:'收藏',parentId:null},
    {id:'b',name:'图片',parentId:'a'},
    {id:'c',name:'摄影',parentId:'b'},
    {id:'d',name:'街拍',parentId:'c'},
    {id:'e',name:'视频',parentId:'a'}
  ];
  assert.equal(categoryPath(tree,'d'),'收藏 / 图片 / 摄影 / 街拍');
  assert.deepEqual([...categoryDescendantIds(tree,'b')].sort(),['b','c','d']);
  assert.equal(canMoveCategory(tree,'b','d'),false);
  assert.equal(canMoveCategory(tree,'d','a'),true);
  assert.equal(canMoveCategory(tree,'a','missing'),false);
});

test('category helpers tolerate malformed parent cycles', () => {
  const malformed = [
    {id:'x',name:'X',parentId:'y'},
    {id:'y',name:'Y',parentId:'x'}
  ];
  assert.ok(categoryPath(malformed,'x').includes('X'));
  assert.equal(categoryDescendantIds(malformed,'x').size,2);
  assert.equal(canMoveCategory(malformed,'x','y'),false);
});
