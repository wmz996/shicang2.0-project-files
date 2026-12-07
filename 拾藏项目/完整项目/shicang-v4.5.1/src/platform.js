// 米仓 4.0 · 平台适配层
//
// 这一层把「浏览器能力」收在一个文件里：保存文件、系统分享、生成 File。
// 以后要做成原生小软件（Capacitor / Tauri / React Native WebView），
// 只需要替换本文件的实现，界面与业务代码不用动。
//
// 约定：
//   downloadBlob(blob, name)          触发浏览器下载，返回 void
//   saveBlob(blob, name)              优先系统「另存为」，返回 true 表示已处理
//   canShareFiles()                   当前平台是否支持分享文件
//   shareFiles(parts, title)          调系统分享面板，返回 true 表示成功或用户取消
//   toFile(blob, name)                包成 File，供分享/上传接口使用

export function toFile(blob, name) {
  return new File([blob], name, { type: blob.type || 'application/octet-stream' });
}

export function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export async function saveBlob(blob, name) {
  if (typeof window.showSaveFilePicker !== 'function') return false;
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: name,
      types: [{ description: '米仓文件', accept: { 'application/zip': ['.zip'], 'application/json': ['.json'] } }],
    });
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
    return true;
  } catch (error) {
    // 用户主动取消也算已处理，不再触发下载，避免重复保存
    return error?.name === 'AbortError';
  }
}

export function canShareFiles() {
  // 关键：不能只看 navigator.canShare 是否存在。
  // 桌面 Chrome / Vivaldi / 部分国产内核都有这个函数，但不支持分享「文件」，
  // 直接调用会抛 NotSupportedError，界面上却已经显示「分享」按钮 —— 4.1 的坑。
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') return false;
  try {
    const probe = new File([new Uint8Array(1)], 'probe.zip', { type: 'application/zip' });
    return navigator.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

/** 当前平台能怎么把文件交出去：系统分享 / 存到文件夹 / 只能下载。 */
export function shareSupport() {
  if (canShareFiles()) return 'share';
  if (typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function') return 'folder';
  return 'download';
}

/** 选中一个文件夹，把多个文件写进去（Chromium 系可用）。 */
export async function saveBlobsToFolder(parts, { folderName = '米仓备份' } = {}) {
  if (typeof window.showDirectoryPicker !== 'function') return false;
  try {
    const dir = await window.showDirectoryPicker({ mode: 'readwrite', id: 'micang-export' });
    const sub = typeof dir.getDirectoryHandle === 'function'
      ? await dir.getDirectoryHandle(folderName, { create: true })
      : dir;
    for (const part of parts) {
      const handle = await sub.getFileHandle(part.name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(part.blob);
      await writable.close();
    }
    return true;
  } catch (error) {
    return error?.name === 'AbortError' ? 'cancelled' : false;
  }
}

/** 分享纯文本（网址、说明），几乎所有移动端浏览器都支持。 */
export async function shareText(text, title = '米仓') {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return false;
  try {
    await navigator.share({ text, title });
    return true;
  } catch (error) {
    return error?.name === 'AbortError';
  }
}

/**
 * 先把 Blob 包成 File 并缓存。
 * 系统分享必须在「用户点击」的同一瞬间调用，中间只要 await 过（读库、打包、算校验和），
 * 浏览器就会判定没有用户手势而拒绝。所以分成两步：准备 → 分享。
 */
export function prepareShareFiles(parts) {
  if (typeof File !== 'function') return [];
  try {
    const files = parts.map(part => toFile(part.blob, part.name));
    if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function') return [];
    return navigator.canShare({ files }) ? files : [];
  } catch {
    return [];
  }
}

/** 同步调用系统分享面板；files 必须已经准备好，调用前不要 await。 */
export function sharePreparedFiles(files, title) {
  if (!files?.length) return Promise.resolve(false);
  try {
    return navigator.share({ files, title }).then(() => true).catch(error => error?.name === 'AbortError');
  } catch (error) {
    return Promise.resolve(error?.name === 'AbortError');
  }
}

export async function shareFiles(parts, title) {
  const files = prepareShareFiles(parts);
  if (!files.length) return false;
  return sharePreparedFiles(files, title);
}

// 原生端可在这里接：云盘上传（WebDAV / 各家 SDK）、文件系统写入、后台导出。
// 只要保持上面的函数签名，调用方无需修改。
export const platform = {
  name: 'web',
  downloadBlob,
  saveBlob,
  saveBlobsToFolder,
  canShareFiles,
  shareSupport,
  shareFiles,
  prepareShareFiles,
  sharePreparedFiles,
  shareText,
  toFile,
};
