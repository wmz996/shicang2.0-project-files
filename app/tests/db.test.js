import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

const local = new Map();
globalThis.localStorage = {
  getItem:key=>local.has(key)?local.get(key):null,
  setItem:(key,value)=>local.set(key,String(value)),
  removeItem:key=>local.delete(key)
};
globalThis.window=globalThis;

const db=await import('../src/db.js');

test('restore stages a complete dataset and switches only after validation', async()=>{
  await db.initDB();
  await db.put('records',{id:'old-record',title:'保留在旧库'});
  const bundle={
    records:[{id:'new-record',title:'新数据集'}],
    assets:[{id:'asset-1',name:'sample',blob:new Blob(['abc'])}],
    categories:[{id:'cat-1',name:'分类',parentId:null}],
    tags:[{id:'tag-1',name:'标签'}],
    fieldDefinitions:[],savedViews:[],meta:[{key:'source',value:'test'}],syncMeta:[]
  };
  const before=db.getActiveDatabaseName();
  const staged=await db.createStagingDatabase(bundle);
  assert.equal(db.getActiveDatabaseName(),before);
  assert.deepEqual((await db.getAll('records')).map(x=>x.id),['old-record']);
  await db.activateStagingDatabase(staged.name);
  assert.equal(db.getActiveDatabaseName(),staged.name);
  assert.deepEqual((await db.getAll('records')).map(x=>x.id),['new-record']);
  assert.equal((await db.getAll('assets')).length,1);

  localStorage.setItem('micang-active-database','micang_library');
  await db.initDB();
  assert.deepEqual((await db.getAll('records')).map(x=>x.id),['old-record']);
  await db.discardStagingDatabase(staged.name);
});

test('a staging write with an unknown store is rejected before creating a dataset', async()=>{
  await db.initDB();
  await assert.rejects(()=>db.createStagingDatabase({records:[],unknown:[]}),/未知数据表/);
  assert.equal(db.getActiveDatabaseName(),'micang_library');
});


test('invalid staged restore is rejected before a temporary database is created', async()=>{
  await db.initDB();
  const baseline=(await db.getAll('records')).map(x=>x.id);
  await db.put('records',{id:'safe-record',title:'当前数据'});
  const before=db.getActiveDatabaseName();
  await assert.rejects(()=>db.createStagingDatabase({
    records:[{id:'broken-record',title:'引用缺失附件',assetIds:['not-present']}],
    assets:[],categories:[],tags:[]
  }),/不存在的附件/);
  assert.equal(db.getActiveDatabaseName(),before);
  assert.deepEqual((await db.getAll('records')).map(x=>x.id).sort(),[...baseline,'safe-record'].sort());
});


test('record and attachments commit atomically; a failed record cannot leave orphan blobs', async()=>{
  await db.initDB();
  await assert.rejects(()=>db.putRecordWithAssets(
    {title:'missing key path'},
    [{id:'orphan-candidate',name:'large-video.mp4',blob:new Blob(['video'])}],
    [{id:'orphan-tag',name:'should-roll-back'}]
  ));
  assert.equal(await db.get('assets','orphan-candidate'),undefined);
  assert.equal(await db.get('tags','orphan-tag'),undefined);
  await db.putRecordWithAssets(
    {id:'atomic-record',title:'saved',assetIds:['atomic-asset']},
    [{id:'atomic-asset',name:'sample.jpg',blob:new Blob(['image'])}],
    [{id:'atomic-tag',name:'saved-tag'}]
  );
  assert.equal((await db.get('records','atomic-record')).assetIds[0],'atomic-asset');
  assert.equal((await db.get('assets','atomic-asset')).blob.size,5);
  assert.equal((await db.get('tags','atomic-tag')).name,'saved-tag');
});
