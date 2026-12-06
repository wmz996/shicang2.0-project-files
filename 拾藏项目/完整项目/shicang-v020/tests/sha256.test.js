import test from 'node:test';
import assert from 'node:assert/strict';
import { Sha256 } from '../src/services/sha256.js';

test('incremental SHA-256 matches standard empty and abc vectors',()=>{
  assert.equal(new Sha256().digest(),'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(new Sha256().update(new TextEncoder().encode('abc')).digest(),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('incremental SHA-256 is independent of chunk boundaries',()=>{
  const bytes=new TextEncoder().encode('The quick brown fox jumps over the lazy dog'.repeat(100));
  const whole=new Sha256().update(bytes).digest();
  const chunks=new Sha256();for(let i=0;i<bytes.length;i+=7)chunks.update(bytes.subarray(i,i+7));
  assert.equal(chunks.digest(),whole);
});
