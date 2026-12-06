# 米仓（Micang）项目档案索引

> 开发分支：`dev/0.3.0-mainline`；正式基线：`main`（0.2.0）。

| 路径 | 用途 |
|---|---|
| `app/` | 唯一应用工程 |
| `app/src/` | 唯一权威源码 |
| `app/tests/` | 自动化测试 |
| `app/docs/` | 架构、规格、备份和 Android 复测文档 |
| `app/scripts/` | 构建与下载包校验 |
| `archives/` | 只读历史导入包 |
| `PROJECT_INDEX.md` | 本索引 |
| `VERSION_HISTORY.md` | 版本时间线 |
| `REPOSITORY_AUDIT.md` | 目录和生成物审计 |

## 构建生成物
`cd app && npm install && npm run build` 会生成：
- `app/vendor/`：本地 ZIP 引擎。
- `app/downloads/source-code.zip`：从权威源码、测试、脚本和运行文件生成。
- `app/downloads/developer-handoff.zip`：从当前 README、STATUS 和 docs 生成。

这些均不提交 Git；根级 `.gitignore` 已忽略。不要重新建立手工维护的源码/交接镜像目录。

## 规则
- 新开发只进入 `dev/0.3.0-mainline`；`main` 保留 0.2.0 基线。
- 数据库 schema、持久化 ID、备份格式变化必须配套迁移/兼容逻辑和测试。
- 不自动删除旧数据库、用户数据或 OPFS 备份。
- 历史 `shicang` 标识暂时保留，不机械替换。
- CI 通过不等于 Android 真机和大文件压力测试通过。
