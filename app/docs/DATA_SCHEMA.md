# 数据结构 v2

## Record
- `id`：稳定 ID。
- `type`：`image | video | web | text`。
- `title`、`author`、`source`、`note`。
- `categoryId`：一个主要分类 ID，可指向一级或二级分类。
- `tagIds`：多个 Tag ID。
- `links`：HTTP/HTTPS URL 数组。
- `assetIds`、`coverAssetId`：附件引用。
- `content`：扩展属性对象，包含 `series`、`foundAt`、`status`、`rating`、`localPath`、`rights`、`imageCount`、`videoCount`、`quantityNote`、`subjects`、`textContent`。
- `createdAt`、`updatedAt`、`deletedAt`、`schemaVersion`。

## Category
`id`、`name`、`parentId`、`sortOrder`、`createdAt`、`updatedAt`。当前界面最多两级。父分类可以直接关联收藏；查看父分类时包含子分类记录。

## Tag
`id`、`name`、`group`、`createdAt`、`updatedAt`。同名标签全库复用；标签组不是分类。

## Asset
`id`、`name`、`mime`、`size`、`sha256`、`createdAt`、`blob`、`thumbnailBlob`。Blob 存在 IndexedDB 的 assets 仓库，不嵌入 Record。

## 状态与版权
状态：`record` 仅记录、`triage` 待整理、`archived` 已归档、`broken` 链接失效、`duplicate` 重复。
版权：`unmarked` 未标注、`official` 官方/正版、`licensed` 已授权、`unclear` 来源不明、`suspected` 疑似盗版。它们只是用户自我标记，不代表软件核验真实性。

## 迁移
v1 记录缺少 content 时由规范化函数补齐默认值。旧版收藏索引 ZIP 的扁平分类转换为一级分类；原始字段尽可能映射至 v2 content。旧版备份实际包含的缩略图才可迁移，不会凭空恢复原始文件。
