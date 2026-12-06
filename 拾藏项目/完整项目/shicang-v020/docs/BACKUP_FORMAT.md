# 备份格式

ZIP 内包含：
- `manifest.json`：格式版本、应用版本、对象计数和附件总量。
- `records.json`：记录数组。
- `categories.json`：分类数组，含 parentId。
- `tags.json`：标签数组。
- `assets.json`：附件元数据。
- `assets/<id>.<ext>`：原始附件二进制。
- `checksums.json`：附件 SHA-256。

导入前先解析和校验，再生成 ID 冲突处理结果，用户确认后写入 IndexedDB。冲突不会按标题自动合并。JSON 导入不含附件。旧版收藏索引 ZIP（collection.json + images/）可转换，但只能恢复 ZIP 中实际存在的文件。

当前实现为 ZIP32、无压缩存储：单个文件和压缩包有 4GB 上限，条目数也有 ZIP32 上限；打包会额外占用内存。超大数据应分批备份，不能将 20GB 视为已验证能力。
