import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildZip, readZip, sha256, createSha256 } from '../src/zip.js';

test('ZIP 往返：UTF-8 文件名与二进制内容', async () => {
  const bytes = new Uint8Array([0, 1, 2, 250, 251, 252, 10, 13]);
  const zip = await buildZip([
    { name: 'manifest.json', data: new TextEncoder().encode('{"ok":true}') },
    { name: 'assets/测试-01.bin', data: new Blob([bytes]) },
    { name: 'empty.txt', data: new Uint8Array(0) },
  ]);
  assert.ok(zip.size > 0);
  const files = await readZip(zip);
  assert.equal(await files.get('manifest.json').text(), '{"ok":true}');
  assert.deepEqual(new Uint8Array(await files.get('assets/测试-01.bin').arrayBuffer()), bytes);
  assert.equal(files.get('empty.txt').size, 0);
});

test('ZIP 拒绝路径穿越', async () => {
  const zip = await buildZip([{ name: '../evil.txt', data: new Uint8Array([1]) }]);
  await assert.rejects(() => readZip(zip), /不安全/);
});

test('sha256 与 Node crypto 一致（多块输入）', async () => {
  const data = new Uint8Array(1024 * 1024 + 7);
  for (let i = 0; i < data.length; i++) data[i] = i % 251;
  const expected = createHash('sha256').update(data).digest('hex');
  assert.equal(await sha256(new Blob([data])), expected);
});

test('增量 SHA-256 分块与一次更新结果相同', () => {
  const data = new Uint8Array(1000).map((_, i) => i % 256);
  const one = createSha256();
  one.update(data);
  const chunked = createSha256();
  for (let i = 0; i < data.length; i += 37) chunked.update(data.subarray(i, i + 37));
  assert.equal(one.digestHex(), chunked.digestHex());
});

test('空文件 SHA-256', () => {
  const expected = createHash('sha256').digest('hex');
  assert.equal(createSha256().digestHex(), expected);
});

test('读取 ZIP 会核对 CRC：内容被改动就报错', async () => {
  const zip = await buildZip([{ name: 'assets/a.bin', data: new Uint8Array([1, 2, 3, 4, 5]) }]);
  const bytes = new Uint8Array(await zip.arrayBuffer());
  // 找到 store 条目里那段数据（特征字节序列），改掉一个字节模拟损坏
  let at = -1;
  for (let i = 0; i < bytes.length - 5; i++) {
    if (bytes[i] === 1 && bytes[i + 1] === 2 && bytes[i + 2] === 3 && bytes[i + 3] === 4 && bytes[i + 4] === 5) { at = i; break; }
  }
  assert.ok(at > 0);
  bytes[at + 2] = 99;
  await assert.rejects(() => readZip(new Blob([bytes])), /CRC/);
});

test('读取 ZIP 默认校验 CRC，正常文件照常通过', async () => {
  const zip = await buildZip([{ name: 'a.txt', data: new TextEncoder().encode('hello 米仓') }]);
  const files = await readZip(zip);
  assert.equal(await files.get('a.txt').text(), 'hello 米仓');
});
