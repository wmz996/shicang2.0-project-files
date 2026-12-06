import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRecord, normalizeCategory, normalizeTag, normalizeFieldDefinition, normalizeSavedView, safeHttpUrl, TYPES, categoryPath, categoryDescendantIds, canMoveCategory } from '../src/model.js';
import { zipStore, unzip } from '../src/backup.js';
import { queryLibrary } from '../src/services/library-query.js';

globalThis.window = globalThis;

test('record normalization keeps stable id and valid type', () => {
  const r = normalizeRecord({ id:'record-1', type:'image', title:'  示例  ', links:['https://example.com','javascript:alert(1)'], tagIds:['a','a'] });
  assert.equal(r.id, 'record-1');
  assert.equal(r.title, '示例');
  assert.equal(r.type, 'image');
  assert.deepEqual(r.links, ['https://example.com/']);
  assert.deepEqual(r.tagIds, ['a']);
  assert.equal(r.schemaVersion, 3);
  assert.equal(r.revision, 1);
  assert.deepEqual(r.customFields, {});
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

test('legacy v2 records normalize into the v3 model without losing core fields', () => {
  const legacy = normalizeRecord({
    id:'legacy-1',type:'image',title:'旧数据',author:'作者',
    assetIds:['asset-1'],content:{series:'旧作品',rating:4,status:'archived'}
  });
  assert.equal(legacy.id,'legacy-1');
  assert.equal(legacy.title,'旧数据');
  assert.equal(legacy.content.series,'旧作品');
  assert.equal(legacy.content.rating,4);
  assert.equal(legacy.coverAssetId,'asset-1');
  assert.equal(legacy.schemaVersion,3);
  assert.deepEqual(legacy.customFields,{});
});

test('custom field definitions and saved views normalize to portable structures', () => {
  const field=normalizeFieldDefinition({key:'creator-name',label:'创作者',type:'text'});
  assert.equal(field.key,'creator-name');
  assert.equal(field.enabled,true);
  const view=normalizeSavedView({name:'待整理',slot:2,filters:{status:'triage',tagIds:['t1']}});
  assert.equal(view.slot,2);
  assert.equal(view.filters.status,'triage');
  assert.deepEqual(view.filters.tagIds,['t1']);
  assert.equal(normalizeSavedView({slot:99}).slot,5);
});

test('library query service combines filters and searches custom fields', () => {
  const categories=[
    {id:'root',name:'收藏',parentId:null},
    {id:'images',name:'图片',parentId:'root'},
    {id:'photo',name:'摄影',parentId:'images'}
  ];
  const rows=[
    normalizeRecord({id:'a',type:'image',title:'街拍',categoryId:'photo',tagIds:['t'],content:{status:'triage',rights:'unmarked'},customFields:{camera:'Leica'}}),
    normalizeRecord({id:'b',type:'video',title:'旅行',categoryId:'root',tagIds:['t'],content:{status:'archived'}}),
    normalizeRecord({id:'c',type:'image',title:'已删除',categoryId:'photo',deletedAt:'2026-01-01'})
  ];
  const result=queryLibrary(rows,{type:'image',categoryId:'images',tagIds:['t'],query:'leica',sort:'title'},categories,[{id:'t',name:'摄影'}]);
  assert.deepEqual(result.map(r=>r.id),['a']);
});
