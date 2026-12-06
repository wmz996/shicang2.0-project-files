// 米仓 4.0 · 轻量 ZIP 读写
// 写入：流式计算 CRC，最终用 Blob 片段拼装，不把全部附件复制进内存。
// 读取：只读中央目录与需要的条目片段，支持 ZIP32 与 deflate。
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crcUpdate(crc, bytes) {
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return crc;
}

const CHUNK = 4 * 1024 * 1024;

export async function crc32OfBlob(blob, onChunk) {
  let crc = 0xFFFFFFFF;
  let offset = 0;
  while (offset < blob.size) {
    const slice = blob.slice(offset, Math.min(blob.size, offset + CHUNK));
    const bytes = new Uint8Array(await slice.arrayBuffer());
    crc = crcUpdate(crc, bytes);
    offset += bytes.length;
    if (onChunk) onChunk(bytes.length);
    if (!bytes.length) break;
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

function dosTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

function localHeader(name, crc, size, time, date) {
  const buf = new Uint8Array(30 + name.length);
  const v = new DataView(buf.buffer);
  v.setUint32(0, 0x04034B50, true);
  v.setUint16(4, 20, true);
  v.setUint16(6, 0x0800, true); // UTF-8 文件名
  v.setUint16(8, 0, true);      // store
  v.setUint16(10, time, true);
  v.setUint16(12, date, true);
  v.setUint32(14, crc, true);
  v.setUint32(18, size, true);
  v.setUint32(22, size, true);
  v.setUint16(26, name.length, true);
  buf.set(name, 30);
  return buf;
}

function centralHeader(name, crc, size, offset, time, date) {
  const buf = new Uint8Array(46 + name.length);
  const v = new DataView(buf.buffer);
  v.setUint32(0, 0x02014B50, true);
  v.setUint16(4, 20, true);
  v.setUint16(6, 20, true);
  v.setUint16(8, 0x0800, true);
  v.setUint16(10, 0, true);
  v.setUint16(12, time, true);
  v.setUint16(14, date, true);
  v.setUint32(16, crc, true);
  v.setUint32(20, size, true);
  v.setUint32(24, size, true);
  v.setUint16(28, name.length, true);
  v.setUint32(42, offset, true);
  buf.set(name, 46);
  return buf;
}

/**
 * @param {{name:string, data:Blob|Uint8Array}[]} entries
 * @returns {Promise<Blob>}
 */
export async function buildZip(entries, onProgress = () => {}) {
  const parts = [];
  const central = [];
  const { time, date } = dosTime();
  let offset = 0;
  let processed = 0;
  const totalBytes = entries.reduce((s, e) => s + (e.data instanceof Blob ? e.data.size : e.data.byteLength), 0);

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const name = encoder.encode(String(entry.name).replace(/^\/+/, ''));
    const blob = entry.data instanceof Blob ? entry.data : new Blob([entry.data]);
    const size = blob.size;

    if (size > 0xFFFFFFFF) throw new Error(`文件 ${entry.name} 超过 4GB，ZIP32 无法容纳，请改用分卷导出`);
    const crc = await crc32OfBlob(blob, n => {
      processed += n;
      onProgress({ done: i + 1, total: entries.length, bytes: processed, totalBytes });
    });

    parts.push(localHeader(name, crc, size, time, date), blob);
    central.push(centralHeader(name, crc, size, offset, time, date));
    offset += 30 + name.length + size;
    onProgress({ done: i + 1, total: entries.length, bytes: processed, totalBytes });
  }

  let centralSize = 0;
  for (const c of central) centralSize += c.length;
  if (offset > 0xFFFFFFFF || centralSize > 0xFFFFFFFF) {
    throw new Error('备份总大小超过 4GB，ZIP32 无法容纳，请使用分卷导出');
  }
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054B50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  return new Blob([...parts, ...central, eocd], { type: 'application/zip' });
}

function u16(dv, p) { return dv.getUint16(p, true); }
function u32(dv, p) { return dv.getUint32(p, true); }

async function inflateRaw(blob) {
  if (!('DecompressionStream' in window)) throw new Error('当前浏览器不支持解压 deflate 压缩的 ZIP');
  const stream = blob.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Blob([await new Response(stream).arrayBuffer()]);
}

/**
 * 读取 ZIP，返回 Map<文件名, Blob>。只加载中央目录和实际需要的条目。
 */
export async function readZip(blob, onProgress = () => {}, { verifyCrc = true } = {}) {
  if (blob.size < 22) throw new Error('ZIP 文件过小或已损坏');
  const tailSize = Math.min(blob.size, 66000);
  const tailStart = blob.size - tailSize;
  const tail = new Uint8Array(await blob.slice(tailStart).arrayBuffer());
  const tv = new DataView(tail.buffer);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054B50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP 文件结构无效（找不到目录结尾）');
  const count = u16(tv, eocd + 10);
  const cdSize = u32(tv, eocd + 12);
  const cdOffset = u32(tv, eocd + 16);
  if (count === 0xFFFF || cdOffset === 0xFFFFFFFF) throw new Error('暂不支持 ZIP64 格式的超大压缩包，请使用米仓导出的分卷备份');
  if (count > 200000) throw new Error('ZIP 条目数量异常，已停止读取');
  if (cdOffset + cdSize > blob.size) throw new Error('ZIP 中央目录超出文件范围');

  const cd = new Uint8Array(await blob.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const cv = new DataView(cd.buffer);
  let p = 0;
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > cd.length || u32(cv, p) !== 0x02014B50) throw new Error('ZIP 中央目录损坏');
    const method = u16(cv, p + 10);
    const crc = u32(cv, p + 16);
    const compSize = u32(cv, p + 20);
    const nameLen = u16(cv, p + 28);
    const extraLen = u16(cv, p + 30);
    const commentLen = u16(cv, p + 32);
    const localOffset = u32(cv, p + 42);
    const name = decoder.decode(cd.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!name || name.endsWith('/')) continue;
    if (name.startsWith('/') || name.split('/').includes('..') || name.includes('\\..')) {
      throw new Error('ZIP 中包含不安全的文件路径');
    }
    entries.push({ name, method, crc, compSize, localOffset });
  }

  const out = new Map();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.localOffset + 30 > blob.size) throw new Error(`ZIP 条目损坏：${e.name}`);
    const head = new Uint8Array(await blob.slice(e.localOffset, e.localOffset + 30).arrayBuffer());
    const hv = new DataView(head.buffer);
    if (u32(hv, 0) !== 0x04034B50) throw new Error(`ZIP 本地文件头损坏：${e.name}`);
    const nl = u16(hv, 26);
    const el = u16(hv, 28);
    const start = e.localOffset + 30 + nl + el;
    const raw = blob.slice(start, start + e.compSize);
    if (raw.size !== e.compSize) throw new Error(`ZIP 条目被截断：${e.name}`);
    let data;
    if (e.method === 0) data = raw;
    else if (e.method === 8) data = await inflateRaw(raw);
    else throw new Error(`不支持的 ZIP 压缩方式：${e.method}`);
    // 校验条目 CRC：大附件跳过 SHA-256 时，这是唯一能发现「大小一样但内容坏了」的兜底。
    if (verifyCrc) {
      const actual = await crc32OfBlob(data);
      if (actual !== e.crc) throw new Error(`附件数据损坏：${e.name}（CRC 校验不通过，建议重新导出这一卷）`);
    }
    out.set(e.name, data);
    onProgress({ done: i + 1, total: entries.length, name: e.name });
  }
  return out;
}

// 增量 SHA-256：大视频校验时不会一次性把整个文件读进内存。
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function createSha256() {
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  let buffer = new Uint8Array(64);
  let bufferLen = 0;
  let total = 0;

  function block(bytes, off) {
    for (let i = 0; i < 16; i++) {
      w[i] = (bytes[off + i * 4] << 24) | (bytes[off + i * 4 + 1] << 16) | (bytes[off + i * 4 + 2] << 8) | bytes[off + i * 4 + 3];
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }

  return {
    update(bytes) {
      total += bytes.length;
      let off = 0;
      if (bufferLen) {
        const need = Math.min(64 - bufferLen, bytes.length);
        buffer.set(bytes.subarray(0, need), bufferLen);
        bufferLen += need;
        off = need;
        if (bufferLen === 64) { block(buffer, 0); bufferLen = 0; }
      }
      while (off + 64 <= bytes.length) { block(bytes, off); off += 64; }
      if (off < bytes.length) {
        buffer.set(bytes.subarray(off), 0);
        bufferLen = bytes.length - off;
      }
    },
    digestHex() {
      const bitLenHi = Math.floor(total / 0x20000000);
      const bitLenLo = (total * 8) >>> 0;
      const padLen = bufferLen < 56 ? 56 - bufferLen : 120 - bufferLen;
      const pad = new Uint8Array(padLen + 8);
      pad[0] = 0x80;
      const pv = new DataView(pad.buffer);
      pv.setUint32(padLen, bitLenHi, false);
      pv.setUint32(padLen + 4, bitLenLo, false);
      this.update(pad);
      return [...h].map(x => x.toString(16).padStart(8, '0')).join('');
    },
  };
}

export async function sha256(blobOrBytes) {
  const blob = blobOrBytes instanceof Blob ? blobOrBytes : new Blob([blobOrBytes]);
  const hasher = createSha256();
  let offset = 0;
  while (offset < blob.size) {
    const slice = blob.slice(offset, Math.min(blob.size, offset + CHUNK));
    hasher.update(new Uint8Array(await slice.arrayBuffer()));
    offset += slice.size;
  }
  return hasher.digestHex();
}
