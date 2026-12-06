# 仓库整理与重复文件审计

## 本轮调整
- 原 `拾藏项目/完整项目/shicang-v020/` 收敛到根目录 `app/`。
- 原始 0.2.0 输入包移至 `archives/legacy-0.2.0-project.zip`，原始字节保留。
- 删除一次性 `unpack-project.yml` 解包工作流；归档已导入，不再保留可写仓库的临时解包入口。
- CI 工作流改名为 `.github/workflows/micang-ci.yml`。
- 删除手工 `source-code/` 源码镜像，源码 ZIP 改由构建脚本从权威工程生成。
- 删除旧 `developer-handoff/` 快照，交接 ZIP 改由当前 README、STATUS 和 docs 生成。
- 新增根级 `.gitignore`，忽略 Node 依赖、vendor、downloads 和系统临时文件。

## 当前权威路径
- `app/src/`：唯一权威源码。
- `app/tests/`：自动化测试。
- `app/docs/`：项目技术文档。
- `app/scripts/`：构建与校验脚本。
- `archives/`：只读历史输入包。

## 删除依据和安全边界
被删除的源码镜像与权威源码具有相同 Git blob SHA；交接目录属于旧快照，部分文件与当前 docs 重复，另有旧版状态/交接说明。当前构建脚本已改为从权威目录生成交付 ZIP。Git 历史仍保留被移除文件的历史版本，原始 0.2.0 压缩包也保留在 archives。

未删除用户浏览器数据、IndexedDB、OPFS 备份或旧版兼容导入代码；未改写 Git 历史，未修改 `main`；未批量替换数据库名、缓存键和历史兼容标识。
