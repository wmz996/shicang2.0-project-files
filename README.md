# 米仓（Micang）

手机优先、本地优先的个人收藏与数字资源索引应用。

- **[app/](app/)**：唯一权威应用工程，包含 PWA、源码、测试、构建脚本和技术文档。
- **[archives/](archives/)**：只读历史输入包。
- **[PROJECT_INDEX.md](PROJECT_INDEX.md)**：项目结构和维护入口。
- **[VERSION_HISTORY.md](VERSION_HISTORY.md)**：版本时间线。
- **[REPOSITORY_AUDIT.md](REPOSITORY_AUDIT.md)**：目录整理和重复文件审计。

## 当前版本
- 0.2.0：正式可运行基线，保留在 `main`。
- 0.3.0：开发预览，唯一开发主线为 `dev/0.3.0-mainline`，尚非正式发布版。

## 构建
进入 `app/`，使用 Node.js 22 或更高版本：
```sh
npm install
npm run build
npm test
```
部署时必须部署构建后的整个 `app/` 目录，不能只复制 `index.html`。通过 HTTPS 静态托管访问；不要用 `file://` 打开，因为 ES modules、IndexedDB 和 Service Worker 需要安全上下文。

## 维护纪律
1. 新开发只进入 `dev/0.3.0-mainline`；不直接修改 `main`。
2. `app/src/` 是唯一权威源码；源码包和交接包均从权威文件自动生成。
3. 不删除旧数据库兼容路径、用户数据或历史备份。
4. CI 通过不等于 Android 真机、OPFS 实际磁盘和大文件压力测试通过。
5. 历史代码标识 `shicang` 暂时保留，避免破坏数据库名、缓存键和兼容导入。
