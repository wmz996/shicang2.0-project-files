# 架构说明

## 一句话

纯静态单页应用：HTML + 原生 ES 模块，没有构建步骤，没有后端。数据在 IndexedDB，文件在同一个库的另一个存储区，离线靠 Service Worker。

## 模块

| 文件 | 职责 |
| --- | --- |
| `src/model.js` | 常量（类型、状态、版权、排序）、默认记录、规范化函数、格式化工具。所有入口数据都要过一遍规范化。 |
| `src/db.js` | IndexedDB v3。stores：`records` `categories` `tags` `meta` `assets` `blobs`。负责 v2→v3 迁移。 |
| `src/zip.js` | ZIP32 写入与读取、CRC32、增量 SHA-256。写入不复制整包，读取只切片需要的区间。 |
| `src/backup.js` | 导出（单包/分卷/所选/JSON）、导入解析、校验、完整性检查、提交与回滚。 |
| `src/merge.js` | 纯函数：`planMerge` / `pickBlobs` / `normalizeMode`，不碰数据库，可单测。 |
| `src/safety.js` | 导入前整库快照：`takeSnapshot` / `restoreSnapshot` / `snapshotInfo` / `dropSnapshot`，独立库 `shicang_safety`。 |
| `src/docs.js` | 说明中心的结构化文案，同时可转 Markdown 下载。 |
| `src/app.js` | 状态、渲染、事件、编辑器、详情、回收站、设置、导出导入流程、启动与错误兜底。 |
| `sw.js` | 离线缓存与更新策略。 |

## 启动流程

```
applySettings → bindTheme → fillStaticOptions → bindEvents
→ initDB（必要时迁移） → loadShortcuts → refresh（只读元数据）
→ registerServiceWorker → switchView
```

任何一步抛错都会进入 `showFatal`：显示原因，并提供「重新加载」「清理离线缓存并重载」「导出诊断信息」，不会白屏。

## 为什么旧版会卡死

旧版 `refresh()`：

```js
const assets = await getAll('assets'); // 每一行都带 blob
state.assets = assets;
```

渲染列表时并不需要图片内容，但这一步把所有图片/视频的二进制都拉进了内存。几十个视频就足以让移动端标签页被系统杀掉。

4.0 的做法：

- `assets` 行只保留 `id / name / mime / size / width / height / hasThumb / sha256 / createdAt`。
- 文件放 `blobs`，键为 `asset.id`，缩略图键为 `thumb:asset.id`。
- 列表渲染后调用 `hydrateCovers`，只对当前可见卡片逐个取缩略图，生成 `blob:` URL，并在切页/重渲染时回收。
- 详情页、查看器同样按需取原图，不预加载整组。

## 为什么旧版更新后打不开

旧版 `sw.js` 的 `CACHE` 常量没随版本变化，且 fetch 走缓存优先，浏览器永远拿旧 `app.js`；即使服务器上是新代码，页面也在跑旧逻辑。

4.0 的策略：

- `CACHE = 'shicang-static-v4.5.0'`，`activate` 时删除其它 `shicang-static*` 缓存。
- 导航请求：网络优先，失败回退缓存的 `index.html`。
- JS / CSS / manifest：网络优先，成功即写回缓存；断网回退缓存。这样升级后下一次打开就是新代码，不会出现「HTML 更新了、JS 还是旧的」。
- 图标等不变资源：先返回缓存，同时后台请求并更新缓存（stale-while-revalidate）。
- 注册时检测 `waiting`，显示「有新版本」横幅；点击后 `SKIP_WAITING` 并刷新一次。
- 设置里的「清理离线缓存」会注销 Service Worker 并清空 Cache Storage，但不动 IndexedDB。

## 渲染与状态

`state` 是一个普通对象，字段包括记录、附件元数据、分类、标签、筛选条件、选择集合、快捷入口、导出结果等。所有变更走「写库 → `refresh()` → `renderAll()`」，没有虚拟 DOM，直接拼 HTML 字符串，用户数据一律经 `esc()`。

列表分页用 `state.page * PAGE_SIZE` 切片，避免一次渲染上千张卡片。

## 导出流程

`exportBackup()` 读取记录与附件元数据，逐条取 Blob、流式计算 SHA-256、组装 ZIP 条目；按 `partSize` 切卷，卷 1 额外写入 `records.json` / `categories.json` / `tags.json`。`buildZip()` 接收条目数组，最终用 `new Blob([...parts])` 拼装，浏览器负责落盘，内存中不出现完整副本。

## 导入流程

1. 逐个读取 ZIP，解析中央目录，拒绝路径穿越与异常条目数。
2. 识别 `manifest.json`：新格式要求同一 `backupId`、卷号齐全；旧格式（0.2.0）按 `records.json` + `assets.json` + `checksums.json` 读取；更旧的 `collection.json` 走 `legacyConvert`。
3. 逐附件校验 SHA-256（可关闭）。
4. `ZIP` 读取阶段逐条目核对 CRC32（`readZip` 内），与中央目录记录值不一致直接报错，不再只比大小。
5. `planMerge()`（`src/merge.js`，纯函数）产出写入计划：三种模式 `merge` / `overwrite` / `replace`，返回要写的记录、分类、标签、附件，以及要写的 blob 键集合 `blobIds`、冲突说明与跳过数。
6. `commitPreparedImport()` 先按模式处理快照（`replace` 必拍），再按「分类 → 标签 → 附件元数据 → 记录 → Blob」顺序写入，逐批记录写入的键；任一步失败用 `undoImport()` 逐个撤销，`replace` 失败则 `restoreSnapshot()` 整体回滚。

## 安全边界

- 所有外链经 `safeHttpUrl()`，只允许 `http/https`。
- 导入的路径做穿越检查；条目数量上限防止 ZIP 炸弹式的目录攻击。
- 用户输入在写入 HTML 前统一转义；URL 也转义后放入 `href`。
- 没有远程请求，没有分析脚本，没有第三方依赖。

## 4.4 背景层与筛选取值

- **壁纸层**：`body::before` 固定铺满，背景图来自 CSS 变量 `--wallpaper-image`；卡片、面板、弹层各自用 `--card`（由 `--card-alpha` 控制的 rgba），因此壁纸不影响文字对比度。壁纸存于 `meta.appearance`，不写入 assets、不进入备份包。
- **筛选取值**：`state.filterGroups` 只描述「有哪些格子、什么维度」，取值按「维度 + 同维度序号」存：第 1 个格子沿用兼容字段（`state.type`、`state.category`…），第 2 个起放 `state.extraSlots['维度#序号']`。筛选时按格子遍历做 AND，重置与胶囊也按格子处理。这样同一维度可以重复出现且互不覆盖。
- **导入失败诊断**：`prepareImport` 在读取/校验阶段抛出的错误带 `stage`；`handleImport` 记录每一步、文件、UA 与配额，失败时渲染为可复制的诊断面板。

## 4.5 数据安全与两级筛选

- **快照库**：`shicang_safety` 与主库同构（六张表 + `snapshotMeta`）。`takeSnapshot()` 整体复制当前库并记录时间、标签与计数；`restoreSnapshot()` 用快照覆盖主库；`dropSnapshot()` 在导入成功且用户确认后清理。快照只保留最近一份，避免翻倍占用配额。
- **合并语义**：`merge` 只补新东西（同 ID 不同内容另存新 ID）；`overwrite` 替换同 ID、保留本地独有；`replace` 清空后整体写入。旧参数 `restore` 由 `normalizeMode()` 映射到 `overwrite`。
- **缺文件补写**：比较附件时除了哈希，还要检查 `currentBlobIds` 是否真的包含该键；哈希相同但本地缺失，仍进 `blobIds` 重新写入。
- **两级筛选**：自定义字段格子存 `字段名\u0000字段值`，`*` 表示「有值即可」；UI 拆成「选字段」与「选值」两个下拉，值列表来自 `fieldValuesOf()`，因此组合数量是各字段取值之和，不随格子数指数增长。
- **设置分区**：`[data-settings]` 区块由 `setupSettingsSections()` 管理折叠，展开一个就收起其它（`setSettingsOpen()`）；最后打开的那一块记在 `localStorage['shicang_settings_open']`，属于界面偏好、不进备份。



## 4.5.1 混合内容记录约定

`record.type` 是列表展示与主要筛选使用的主类型，不是内容互斥条件。单条记录可以同时包含图片/视频附件（`assetIds`）、多个来源网址（`links`）、纯文本正文（`content.textContent`）与章节（`content.chapters`）。编辑器应始终允许访问这些内容；切换主类型只能改变主标签，不应删除其它内容。数据库与备份格式维持 v3 / v4。
