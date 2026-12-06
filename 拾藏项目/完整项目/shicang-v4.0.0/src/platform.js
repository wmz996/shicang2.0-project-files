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
  return typeof navigator !== 'undefined' && typeof navigator.canShare === 'function';
}

export async function shareFiles(parts, title) {
  if (!canShareFiles()) return false;
  const files = parts.map(part => toFile(part.blob, part.name));
  if (!navigator.canShare({ files })) return false;
  try {
    await navigator.share({ files, title });
    return true;
  } catch (error) {
    return error?.name === 'AbortError';
  }
}

// 原生端可在这里接：云盘上传（WebDAV / 各家 SDK）、文件系统写入、后台导出。
// 只要保持上面的函数签名，调用方无需修改。
export const platform = {
  name: 'web',
  downloadBlob,
  saveBlob,
  canShareFiles,
  shareFiles,
  toFile,
};
