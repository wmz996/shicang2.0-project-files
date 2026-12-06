// 米仓 4.2 · 媒体处理：读时长、抽帧、截取片段
// 设计说明：
//   浏览器里没有 ffmpeg，能做到的是三件事：
//   1) 读元数据（时长、分辨率）——所有浏览器都行；
//   2) 抽帧成图片——所有支持 video 的浏览器都行；
//   3) 截取片段——用 video.captureStream() + MediaRecorder 重新录一段 WebM。
//      这一步 Chrome / Edge / Firefox 可用，Safari 与部分旧内核不支持；
//      不支持时不会假装成功，会明确告诉用户「只能原样保存或只存截图」。

export function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function canClipVideo() {
  if (typeof MediaRecorder === 'undefined') return false;
  if (!HTMLVideoElement.prototype.captureStream) return false;
  return ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'].some(type => {
    try { return MediaRecorder.isTypeSupported(type); } catch { return false; }
  });
}

function pickMime() {
  return ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']
    .find(type => { try { return MediaRecorder.isTypeSupported(type); } catch { return false; } })
    || 'video/webm';
}

export function probeVideo(blob) {
  return new Promise(resolve => {
    const url = URL.createObjectURL(blob);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;
    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      video.removeAttribute('src');
      video.load?.();
      URL.revokeObjectURL(url);
      resolve(value);
    };
    video.onloadedmetadata = () => finish({
      duration: Number.isFinite(video.duration) ? video.duration : null,
      width: video.videoWidth || null,
      height: video.videoHeight || null,
    });
    video.onerror = () => finish({ duration: null, width: null, height: null });
    setTimeout(() => finish({ duration: null, width: null, height: null }), 8000);
    video.src = url;
    video.load();
  });
}

function seekTo(video, time) {
  return new Promise(resolve => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; resolve(true); } };
    video.onseeked = finish;
    try { video.currentTime = Math.max(0, Math.min(time, (video.duration || 0) - 0.05)); } catch { finish(); }
    setTimeout(finish, 5000);
  });
}

function drawFrame(video, maxWidth = 1280, quality = 0.86) {
  const vw = video.videoWidth || 1280;
  const vh = video.videoHeight || 720;
  const scale = Math.min(1, maxWidth / vw);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(vw * scale));
  canvas.height = Math.max(1, Math.round(vh * scale));
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
}

/**
 * 从视频里抽若干帧。mode='even' 均匀分布，mode='times' 用指定秒数。
 * @returns {Promise<{blob: Blob, time: number, width: number, height: number}[]>}
 */
export async function grabFrames(blob, { count = 3, times = null, start = 0, end = null, onProgress = () => {} } = {}) {
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.src = url;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  await new Promise(resolve => {
    let settled = false;
    const finish = () => { if (!settled) { settled = true; resolve(); } };
    video.onloadeddata = finish;
    video.onerror = finish;
    setTimeout(finish, 10000);
    video.load();
  });
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const from = Math.max(0, Number(start) || 0);
  const to = end === null || end === undefined ? duration : Math.min(duration, Number(end) || duration);
  const span = Math.max(0.2, to - from);
  const list = times && times.length
    ? times.map(t => Math.max(0, Math.min(duration, Number(t) || 0)))
    : Array.from({ length: Math.max(1, count) }, (_, i) => from + span * (i + 0.5) / Math.max(1, count));
  const frames = [];
  for (let i = 0; i < list.length; i++) {
    onProgress({ phase: `抽取第 ${i + 1}/${list.length} 张`, done: i, total: list.length });
    await seekTo(video, list[i]);
    const frame = await drawFrame(video, 1280);
    if (frame && frame.size) {
      frames.push({ blob: frame, time: list[i], width: video.videoWidth || null, height: video.videoHeight || null });
    }
  }
  video.removeAttribute('src');
  video.load?.();
  URL.revokeObjectURL(url);
  return frames;
}

/**
 * 截取片段：播放 start→end 的同时用 MediaRecorder 录 stream。
 * 输出 WebM（比原文件小得多，浏览器原生可播）。
 */
export async function clipVideo(blob, { start = 0, end = 15, onProgress = () => {} } = {}) {
  if (!canClipVideo()) throw new Error('当前浏览器不能截取片段');
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.src = url;
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = ok => { if (!settled) { settled = true; ok ? resolve() : reject(new Error('视频无法读取')); } };
    video.onloadeddata = () => finish(true);
    video.onerror = () => finish(false);
    setTimeout(() => finish(false), 12000);
    video.load();
  });
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  const from = Math.max(0, Math.min(Number(start) || 0, Math.max(0, duration - 0.2)));
  const to = Math.min(duration || Number(end) || 0, Number(end) || duration);
  const length = Math.max(0.2, to - from);
  await seekTo(video, from);
  const stream = video.captureStream();
  const mime = pickMime();
  const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 2_500_000 });
  const chunks = [];
  recorder.ondataavailable = event => { if (event.data && event.data.size) chunks.push(event.data); };
  const done = new Promise(resolve => { recorder.onstop = resolve; });
  recorder.start(500);
  video.currentTime = from;
  await video.play().catch(() => {});
  const startedAt = performance.now();
  await new Promise(resolve => {
    const tick = () => {
      const elapsed = (performance.now() - startedAt) / 1000;
      onProgress({ phase: '截取片段', done: Math.min(elapsed, length), total: length });
      if (elapsed >= length) { resolve(); return; }
      requestAnimationFrame(tick);
    };
    tick();
  });
  video.pause();
  recorder.stop();
  await done;
  stream.getTracks().forEach(track => track.stop());
  video.removeAttribute('src');
  video.load?.();
  URL.revokeObjectURL(url);
  const out = new Blob(chunks, { type: 'video/webm' });
  if (!out.size) throw new Error('片段为空，换个区间试试');
  return out;
}
