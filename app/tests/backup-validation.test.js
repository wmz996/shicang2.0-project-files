import test from 'node:test';
import assert from 'node:assert/strict';
import { validateBackupBundle } from '../src/services/backup-validation.js';

const base = () => ({
  records:[{id:'r1',title:'测试记录',categoryId:'c2',tagIds:['t1'],assetIds:['a1'],coverAssetId:'a1'}],
  assets:[{id:'a1',name:'图片.jpg',blob:new Blob(['image'])}],
  categories:[{id:'c1',name:'根目录',parentId:null},{id:'c2',name:'子目录',parentId:'c1'}],
  tags:[{id:'t1',name:'标签'}],
  fieldDefinitions:[],savedViews:[],meta:[],syncMeta:[]
});

test('valid backup bundle accepts deep category chains and complete references',()=>{
  const bundle=base();
  bundle.categories.push({id:'c3',name:'第三级',parentId:'c2'},{id:'c4',name:'第四级',parentId:'c3'},{id:'c5',name:'第五级',parentId:'c4'});
  assert.equal(validateBackupBundle(bundle).records,1);
  assert.equal(validateBackupBundle(bundle).categories,5);
});

test('backup validation rejects duplicate IDs and broken record references',()=>{
  const duplicate=base();duplicate.tags.push({id:'t1',name:'重复'});
  assert.throws(()=>validateBackupBundle(duplicate),/重复 id/i);
  const missingTag=base();missingTag.records[0].tagIds=['missing'];
  assert.throws(()=>validateBackupBundle(missingTag),/不存在的标签/);
  const missingAsset=base();missingAsset.records[0].assetIds=['missing'];
  assert.throws(()=>validateBackupBundle(missingAsset),/不存在的附件/);
});

test('backup validation rejects cyclic or orphaned categories',()=>{
  const cycle=base();cycle.categories[0].parentId='c2';
  assert.throws(()=>validateBackupBundle(cycle),/循环引用/);
  const orphan=base();orphan.categories[1].parentId='missing';
  assert.throws(()=>validateBackupBundle(orphan),/不存在的上级分类/);
});

test('backup validation checks independent thumbnail references and required blobs',()=>{
  const missingThumb=base();missingThumb.assets[0].thumbnailAssetId='missing';
  assert.throws(()=>validateBackupBundle(missingThumb),/独立缩略图/);
  const noBlob=base();delete noBlob.assets[0].blob;
  assert.throws(()=>validateBackupBundle(noBlob),/缺少原始文件/);
  assert.doesNotThrow(()=>validateBackupBundle(noBlob,{requireAssetBlobs:false}));
});

test('backup validation rejects unsupported stores and malformed collections',()=>{
  assert.throws(()=>validateBackupBundle({records:{}}),/数据表格式无效/);
  assert.throws(()=>validateBackupBundle({records:[],secret:[]}),/未知数据表/);
});

test('backup validation accepts linked image thumbnail assets and rejects invalid links',()=>{
  const separate=base();
  separate.assets.push({id:'thumb-1',name:'缩略图.jpg',mime:'image/jpeg',blob:new Blob(['thumb'])});
  separate.assets[0].thumbnailAssetId='thumb-1';
  assert.doesNotThrow(()=>validateBackupBundle(separate));
  const self=base();self.assets[0].thumbnailAssetId='a1';
  assert.throws(()=>validateBackupBundle(self),/自身设为缩略图/);
  const wrong=base();wrong.assets.push({id:'thumb-2',name:'文本',mime:'text/plain',blob:new Blob(['x'])});wrong.assets[0].thumbnailAssetId='thumb-2';
  assert.throws(()=>validateBackupBundle(wrong),/不是图片/);
});
