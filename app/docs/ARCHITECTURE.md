# 架构说明

拾藏 0.2.0 是静态 PWA，无后端、无账号、无第三方运行时依赖。

## 分层
- `src/model.js`：常量、数据规范化、字段默认值和安全 URL 处理。
- `src/db.js`：IndexedDB 访问与事务。
- `src/backup.js`：ZIP 读写、SHA-256 校验、导入冲突处理和旧版迁移。
- `src/app.js`：界面渲染、编辑、筛选、分类标签、批量操作与设置。
- `sw.js`：静态资源缓存；不缓存用户私有数据到 Cache Storage。

## 数据原则
一条 Record 是一个收藏/作品组。附件 Asset 独立保存，Record 通过 assetIds 引用。分类最多两级，分类与媒体类型独立。标签通过 tagIds 多对多引用，标签组只用于管理标签。

## 删除
收藏删除使用 deletedAt 软删除。彻底删除记录不会自动删除附件，避免误删仍被其他记录引用的文件。附件清理策略需单独设计并经过引用检查。

## 安全
导入内容按 JSON 数据解析，不执行 HTML/脚本。外部链接只接受 HTTP/HTTPS，并使用 noopener noreferrer。清空全部数据有双重确认。
