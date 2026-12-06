# 扩展与移植接口

这个项目的定位是「先做成一个网页，但随时可以长成一个正儿八经的软件」。所以代码里刻意留了几道缝，任何 AI 或程序员都可以从这些缝里接东西，而不必推倒重来。

## 已经留好的五道缝

### 1. 平台适配层 `src/platform.js`

所有「只有浏览器才有的能力」都收在这一个文件里：

| 函数 | 作用 | 原生端怎么换 |
| --- | --- | --- |
| `downloadBlob(blob, name)` | 触发浏览器下载 | 换成写手机文件系统 |
| `saveBlob(blob, name)` | 系统「另存为」，返回是否已处理 | 换成原生保存对话框 |
| `canShareFiles()` | 是否能调系统分享 | 原生端恒为 true |
| `shareFiles(parts, title)` | 调系统分享面板 | 换成微信/QQ/网盘 SDK 或系统 Intent |
| `toFile(blob, name)` | 包成 File | 换成原生临时文件句柄 |

界面代码只调这些函数，不直接碰 `navigator.share`、`showSaveFilePicker`。换平台时改一个文件即可。

### 2. 存储层 `src/db.js`

IndexedDB 的读写全部收在这里，导出的是 `getAll / get / put / remove / getBlob / putBlob / setMeta...` 这组函数。要换成 SQLite（Capacitor）、文件系统（Tauri）或云端数据库，只要实现同名函数，`app.js` 不用改。

注意一个硬约束：`assets` 只存元数据，二进制在 `blobs`。换成别的存储时也要保持这个分离，否则会退回「打开卡死」的老路。

### 3. 数据模型 `src/model.js`

纯函数，没有 DOM、没有数据库。`normalizeRecord` 是唯一入口，新字段在这里补默认值。任何语言实现同一套 JSON 结构就能互通。

### 4. 备份格式 `src/zip.js` + `src/backup.js`

ZIP 内部是纯 JSON + 原始文件，格式写在 `docs/BACKUP_FORMAT.md`。别的程序（Python、Go、另一个前端）都能读，不依赖本项目。`zip.js` 里的 SHA-256 是纯 JS 实现，换成原生 `crypto` 也可以，接口一致。

### 5. 文案层 `src/docs.js`

说明中心的内容是结构化数据，既能渲染成 HTML，也能转成 Markdown 下载。要加多语言，在这里按语言拆表即可。

## 想把它变成真软件

推荐两条路：

**Capacitor（最省事）**
1. 把本目录放进 Capacitor 的 `webDir`。
2. 用 `@capacitor/filesystem` 实现 `platform.downloadBlob / saveBlob`。
3. 用 `@capacitor/share` 实现 `shareFiles`。
4. IndexedDB 在 WebView 里可用，可先不动；要更稳再换 SQLite。

**Tauri（体积小、桌面优先）**
1. 同样把目录作为前端资源。
2. 用 Rust 命令实现保存与分享，前端仍只调 `platform.js`。
3. 存储可换 SQLite，按 `db.js` 的函数签名实现适配。

## 想做「上传网盘」

网盘直传需要 OAuth 和后端换 token，纯静态网页做不了。正确的位置是在 `platform.js` 里加一个 `uploadToCloud(parts, provider)`：

- WebDAV（坚果云、群晖）：只需账号密码/应用密码，前端可以直接 PUT，最容易先做。
- 百度网盘 / 阿里云盘 / OneDrive：需要注册应用、走 OAuth 回调，必须有一台服务器或云函数。
- 手机端更实际的做法仍是系统分享，把文件交给已安装的网盘 App。

加这个函数不会影响现有导出流程：导出仍然先生成 Blob，再由平台层决定是保存、分享还是上传。

## 想加新字段 / 新类型

1. `model.js`：`TYPES` 加类型，`normalizeRecord` 补默认值。
2. `index.html`：编辑器与卡片模板加控件。
3. `app.js`：`saveEditor` 读值，`cardHTML` / `openDetail` 展示，`recordText` 纳入搜索。
4. `backup.js`：不用改，记录整体序列化。
5. 旧数据自动兼容，因为读取时都会过一遍规范化。

## 不建议动的地方

- 不要把附件 Blob 放回 `assets` 行。
- 不要改 `sw.js` 的缓存策略为纯缓存优先；要改就同时改缓存名并保留更新提示。
- 不要在渲染循环里同步读附件。

这三条是 0.2.0 翻车的直接原因。
