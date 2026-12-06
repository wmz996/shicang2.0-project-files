# 开发说明

## 环境

- 任意静态服务器（Python、Node、Caddy 都行），不要用 `file://`。
- Node 18+ 仅用于跑测试，运行应用本身不需要 Node。
- 无构建步骤、无依赖、无打包器；改完文件刷新即可。

```bash
python3 -m http.server 8000
npm test
```

## 代码约定

- ES 模块，浏览器原生 `import`，路径带 `./` 与扩展名。
- 所有写入 HTML 的用户数据必须过 `esc()`；所有外链必须过 `safeHttpUrl()`。
- 数据库读写只通过 `src/db.js` 导出的函数，不在业务层直接开事务。
- 新增字段时：在 `model.js` 的 `normalizeRecord` / `normalizeAsset` 里补默认值，再改 UI；旧数据靠规范化兜底，不做一次性脚本。
- 新的持久化键放 `meta`，键名用驼峰。

## 改版本号

1. `src/model.js` 的 `APP_VERSION`。
2. `sw.js` 的 `CACHE`（必须改，否则老客户端拿不到新文件）。
3. `package.json` 的 `version`。
4. `CHANGELOG.md` 加一段。

`FORMAT_VERSION` 只在备份格式变化时改；改了要保证 `prepareImport` 能读旧版本。

## 调试

- 应用没有暴露全局状态；需要时临时在 `boot()` 前加 `window.__state = state`，调试完删除。
- 「设置 → 应用与缓存 → 导出诊断信息」会给出记录数、附件数、存储占用、Service Worker 状态与最后一次错误。
- 强制拿新代码：DevTools → Application → Service Workers → Update on reload，或点「清理离线缓存并重载」。
- 检查数据库：DevTools → Application → IndexedDB → `shicang_library`。

## 发布

纯静态，把整个目录原样上传即可。注意：

- 必须保留 `sw.js` 在根目录，作用域才是整站。
- `manifest.webmanifest` 的 `start_url` 与 `scope` 是相对路径，放在子目录也能装。
- 更新后首次访问会先用缓存、后台更新，第二次导航或点横幅刷新后生效。

## 目录

```
index.html
styles.css
sw.js
manifest.webmanifest
src/{model,db,zip,backup,docs,app}.js
tests/*.test.js
docs/*.md
```
