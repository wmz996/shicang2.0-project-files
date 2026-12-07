# 数据结构说明

数据库：IndexedDB `shicang_library`，版本 3。全部为本地数据，不上传。

## 存储区

| store | 主键 | 内容 |
| --- | --- | --- |
| `records` | `id` | 收藏记录（不含任何二进制） |
| `assets` | `id` | 附件元数据 |
| `blobs` | 无（外部键） | 附件二进制；键 `asset.id`，缩略图键 `thumb:asset.id` |
| `categories` | `id` | 分类，任意层级（`parentId` 自引用） |
| `tags` | `id` | 标签，`group` 存「A / B / C」多级路径 |
| `meta` | `key` | 设置、快捷入口、上次备份信息等 |

## 4.2 增量

- `records[].fields`：`[{ name, value, type }]`，自定义字段（KeePass 风格的任意名值对），`type` 目前固定 `text`。
- `records[].content.chapters`：`[{ title, text }]`，电子书 / 长文按章保存；`content.textContent` 仍是全书纯文本，便于搜索。
- `assets[].duration`：视频时长（秒，可能为 null）；`assets[].size` 为字节数，列表卡片据此显示体积。
- `meta` 新增：`filterGroups`（六个筛选维度 key）、`editorHidden`（被隐藏的编辑块 key 数组）。
- 备份 `manifest.formatVersion` 升到 4，并在第一包里多一份 `records.csv`。导入仍接受 v3 与 0.2.0 旧包。

## 记录（records）\n\n\`type\` 是资料库列表使用的主类型标签（image / video / web / text），不是内容互斥开关。同一条记录可同时拥有多个 `assetIds`（图片与视频附件）、多个 `links`、`content.textContent` 与 `content.chapters`。主类型切换不应删除其它内容字段。4.5.1 审查构建保持数据库 v3 与备份格式 v4，不引入迁移。

```json
{
  "id": "uuid",
  "type": "image | video | web | text",
  "title": "标题",
  "author": "作者 / 创作者",
  "source": "来源",
  "links": ["https://…"],
  "note": "备注",
  "categoryId": "uuid | null",
  "tagIds": ["uuid"],
  "assetIds": ["uuid"],
  "coverAssetId": "uuid | null",
  "content": {
    "status": "triage | record | archived | broken | duplicate",
    "rating": 0,
    "series": "作品 / IP",
    "subjects": ["角色 / 出演者"],
    "localPath": "本地位置",
    "rights": "unknown | owned | licensed | reference | restricted",
    "foundAt": "YYYY-MM-DD",
    "imageCount": 0,
    "videoCount": 0,
    "quantityNote": "原始数量备注",
    "textContent": "文本正文"
  },
  "createdAt": "ISO 时间",
  "updatedAt": "ISO 时间",
  "deletedAt": "ISO 时间 | null"
}
```

约定：

- `assetIds` 是「实际存进来的文件」；`imageCount` / `videoCount` 是「作品原本的数量」，两者独立。
- `deletedAt` 不为空表示在回收站；列表默认过滤。
- 所有字段读取时都过 `normalizeRecord()`，缺字段补默认值，非法枚举回退到安全值。

## 附件元数据（assets）

```json
{
  "id": "uuid",
  "name": "原文件名",
  "mime": "image/jpeg",
  "size": 123456,
  "sha256": "十六进制",
  "width": 900,
  "height": 600,
  "hasThumb": true,
  "createdAt": "ISO 时间"
}
```

**不包含 `blob`。** 这是 4.0 与 0.2.0 最重要的区别。旧库里 `assets.blob` 与 `assets.thumbnailBlob` 会在升级时自动搬到 `blobs`。

## 分类（categories）

```json
{ "id": "uuid", "name": "服饰史", "parentId": "uuid | null", "createdAt": "ISO" }
```

`parentId` 只允许指向一级分类；删除一级分类时子分类提升为一级。

## 标签（tags）

```json
{ "id": "uuid", "name": "汉服", "group": "风格", "createdAt": "ISO" }
```

同名标签合并；`group` 为空时显示为「未分组」。

## meta 键

| key | 值 |
| --- | --- |
| `settings` | `{ theme, density, sort }` |
| `shortcuts` | 快捷入口数组，见下 |
| `lastBackup` | `{ at, parts, bytes }` |
| `lastOpenedAt` | ISO 时间 |

### 快捷入口

```json
{
  "id": "sc-all",
  "label": "全部",
  "icon": "▦",
  "kind": "filter | view | search | url",
  "view": "library | manage | data | settings",
  "search": "关键词",
  "url": "https://…",
  "filter": { "type": "web", "status": "triage", "categoryId": "…", "tagId": "…", "sort": "updated" }
}
```

`kind` 决定点击行为；`filter` 中的空字段表示不限。

## 迁移

- v1 / v2 → v3：`assets` 游标遍历，`blob` 写入 `blobs[id]`，`thumbnailBlob` 写入 `blobs['thumb:'+id]` 并置 `hasThumb=true`，随后从行里删除这两个字段。
- 迁移在 `onupgradeneeded` 的同一事务中完成，失败则整个升级回滚，不会留下半迁移状态。
- 同域升级不会丢数据；换域需要导出再导入。
