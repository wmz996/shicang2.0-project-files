# 仓库目录与重复文件审计

> 检查分支：`dev/0.3.0-mainline`
> 检查日期：2026-12-07（UTC+8）
> 本文是目录导航和重复关系说明，不执行删除。

## 目录分区建议

| 分区 | 当前路径 | 用途 | 权威性 |
|---|---|---|---|
| 项目主工作树 | `完整项目/shicang-v020/` | 当前开发工作目录 | 当前分支开发基准 |
| 应用源码 | `完整项目/shicang-v020/src/` | 页面逻辑、数据模型、备份服务 | **源码权威副本** |
| 自动化测试 | `完整项目/shicang-v020/tests/` | 单元/集成/回归测试 | 测试权威副本 |
| 项目文档 | `完整项目/shicang-v020/docs/` | 架构、规格、状态、交接和 Android 复测 | 文档权威副本 |
| 独立源码交付副本 | `完整项目/shicang-v020/source-code/` | 面向导出/交付的源码镜像 | 镜像，不独立开发 |
| 开发交接包 | `完整项目/shicang-v020/developer-handoff/` | 交接文档的打包副本 | 镜像，不独立开发 |
| 历史输入包 | `拾藏_0.2.0_完整项目.zip` | 原始导入材料 | 只读历史档案 |
| 仓库入口文档 | `README.md` | 仓库导航 | 入口 |

## 已确认的相同内容

Git tree 检查发现以下文件路径具有相同 blob SHA，表示 Git 对应文件内容完全相同：

- `完整项目/shicang-v020/src/app.js` 与 `完整项目/shicang-v020/source-code/src/app.js`
- `src/backup.js` 与 `source-code/src/backup.js`
- `src/db.js` 与 `source-code/src/db.js`
- `src/model.js` 与 `source-code/src/model.js`
- `styles.css` 与 `source-code/styles.css`
- `index.html` 与 `source-code/index.html`
- `sw.js` 与 `source-code/sw.js`
- `tests/` 与 `source-code/tests/` 中本次树检查所见的同名测试文件
- `docs/ARCHITECTURE.md`、`docs/DATA_SCHEMA.md`、`docs/DEVELOPMENT.md`、`docs/STORAGE.md`、`docs/TESTING.md` 与 `developer-handoff/docs/` 中对应文件
- 主目录的 `CHANGELOG.md` 与 `developer-handoff/CHANGELOG.md`

以上属于有意保留的交付镜像/交接副本，不是多条开发主线。修改源码时先改 `src/`，再通过构建流程同步交付副本；不要手工在两处分别开发。

## 内容不同、不能误判为重复的文件

- 主目录 `STATUS.md` 与 `developer-handoff/STATUS.md` 内容不同：前者是较完整状态记录，后者是交接摘要。
- 主目录 `docs/AI_HANDOFF.md` 与交接包中的同名文件可能因用途不同而不同；以各自 SHA/内容为准。
- `README.md`、`CHANGELOG.md`、`STATUS.md`、规格文档不是源码副本，不应仅因内容主题相似而合并。

## 本次不做的危险操作

- 不删除重复副本。
- 不移动或批量重命名当前源码路径，避免破坏构建脚本、测试路径、GitHub Actions 和部署配置。
- 不重写 Git 历史。
- 不改 `main`。
- 不批量把历史标识 `shicang` 改成 `micang`；这可能涉及数据库名、缓存键、目录和兼容导入路径。

## 后续可执行的结构演进

等完成独立构建与 CI 验证后，再考虑把历史路径逐步迁移到语义清晰的英文目录（例如 `app/`、`docs/`、`release-archives/`、`handoff/`）。迁移时应保留旧路径映射说明，并通过单独提交完成，避免与功能修复混在一起。
