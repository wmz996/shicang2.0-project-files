# 备份格式

## 文件命名

| 场景 | 名称 |
| --- | --- |
| 整库单包 | `米仓备份-YYYY-MM-DD.zip` |
| 整库分卷 | `米仓备份-YYYY-MM-DD-第N卷共M卷.zip` |
| 所选记录 | `米仓导出-<标题或条数>-YYYY-MM-DD.zip` |
| 仅数据 | `米仓数据-YYYY-MM-DD.json` |
| 诊断 | `米仓诊断-YYYY-MM-DD.json` |

## ZIP 内容

```
manifest.json      清单：格式、版本、卷号、统计
records.json       记录（仅第 1 卷）
categories.json    分类（仅第 1 卷）
tags.json          标签（仅第 1 卷）
assets.json        本卷包含的附件元数据
checksums.json     路径 → SHA-256
README.txt         人读说明
assets/<id>.<ext>  原始附件
thumbs/<id>.jpg    缩略图（可选）
```

`manifest.json` 示例：

```json
{
  "format": "shicang-backup",
  "formatVersion": 3,
  "appVersion": "4.0.0",
  "backupId": "20261206-4f6866",
  "createdAt": "2026-12-06T16:39:27.521Z",
  "scope": "all",
  "counts": { "records": 3, "categories": 0, "tags": 3, "assets": 1 },
  "assetBytes": 24143,
  "part": { "index": 1, "total": 1 }
}
```

- `backupId` 在一次导出内唯一，分卷靠它判定是否同一套备份。
- `part.total` 为 1 时就是单包。
- 附件条目使用 ZIP 的「存储」方式（method 0），不做压缩：图片视频本身已压缩，省去 CPU 与内存峰值。
- 单包走 ZIP32，理论上限 4GB；建议 1GB 以内。更大的库用分卷。

## 导出策略

1. 读取全部记录、分类、标签、附件元数据。
2. 逐附件从 `blobs` 取出，流式计算 SHA-256，登记 `checksums.json`。
3. 按 `partSize` 累计字节数切卷；卷 1 额外带上记录与分类标签。
4. 用 `Blob` 片段拼装 ZIP，交给浏览器下载或分享。

导出过程中不会把整包内容复制进 JS 内存；进度按已完成字节数上报。

## 导入规则

- 选择多个 ZIP 时，必须属于同一 `backupId`，且卷号 1..N 齐全。
- 每个附件按 `checksums.json` 校验 SHA-256；不一致则中止并报出文件名。
- 记录冲突：
  - ID 相同、内容一致 → 跳过；
  - ID 相同、内容不同 → 生成新 ID 另存，原记录不动；
  - ID 不存在 → 直接加入。
- 分类、标签按名称合并，不覆盖已有颜色/分组以外的字段。
- 整个写入在一个 IndexedDB 事务里完成；失败回滚。
- 旧版 0.2.0 的 ZIP（同样有 `manifest.json` + `records.json` + `assets.json` + `checksums.json`）可直接导入；更旧的 `collection.json` 走兼容转换。

## 兼容与限制

- `formatVersion` 高于当前程序会拒绝导入，提示先升级程序。
- 旧版备份里的附件如果没有打包（旧版只导出被引用的附件），缺失的会跳过并在结果里列出。
- JSON 备份不含附件，只恢复记录与元数据。
- 浏览器下载目录里的文件才是真备份；IndexedDB 里的数据随时可能被「清除站点数据」带走。


## 4.5.1 兼容说明

4.5.1 审查构建不改变 ZIP 结构、`manifest.formatVersion`、附件路径、校验方式或分卷规则。记录中的混合内容继续作为 `records.json` 内的普通字段随记录完整导出；图片/视频二进制仍按 `assetIds` 引用并写入 `assets/`。旧 4.5.0 的 v4 备份不需要格式迁移。导入导出代码本轮保持原样。
