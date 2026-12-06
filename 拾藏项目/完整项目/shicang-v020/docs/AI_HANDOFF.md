# AI / 开发者交接

这是一个本地优先的静态 PWA。不要添加后端、账号、云同步或第三方运行时依赖，除非产品方向重新评审。

## 先读
1. `docs/ARCHITECTURE.md`
2. `docs/DATA_SCHEMA.md`
3. `docs/STORAGE.md`
4. `docs/BACKUP_FORMAT.md`
5. `docs/TESTING.md`

## 修改规则
- 不破坏稳定 ID。
- 新增字段要在 normalizeRecord 中补默认值，并保持旧备份可导入。
- IndexedDB 仓库变化必须升级 DB_VERSION 并提供迁移。
- 备份格式变化必须提升 FORMAT_VERSION，并明确兼容策略。
- Record 与 Asset 分离；删除记录不能自动删除可能被引用的附件。
- 分类支持任意深度；父分类和任意层级子分类都允许直接关联记录。
- 标签组只用于标签管理，不得改变收藏归属。
- 所有用户数据导入均视为不可信输入。
- 不得宣称未经实测的容量、浏览器兼容性或恢复成功率。

## 当前已知边界
ZIP32 无压缩；4GB 限制和内存峰值仍存在。20GB 未验证。视频封面依赖浏览器解码能力。Android 实机和旧版真实备份迁移尚需验收。
