# 备份格式

ZIP 内包含：
- `manifest.json`：格式版本、应用版本、对象计数和附件总量。
- `records.json`：记录数组。
- `categories.json`：分类数组，含 parentId。
- `tags.json`：标签数组。
- `assets.json`：附件元数据。
- `assets/<id>.<ext>`：原始附件二进制。
- `assets/<id>.thumbnail.jpg`：可选的独立缩略图 Blob；附件元数据记录缩略图路径及 SHA-256。
- `checksums.json`：附件 SHA-256。

导入前先解析和校验，再生成 ID 冲突处理结果，用户确认后写入 IndexedDB。冲突不会按标题自动合并。JSON 导入不含附件。旧版收藏索引 ZIP（collection.json + images/）可转换，但只能恢复 ZIP 中实际存在的文件。

当前旧实现为 ZIP32、无压缩存储：单个文件和压缩包有 4GB 上限，且会将附件读入内存。为防止浏览器内存耗尽，当前旧版 ZIP 导入和导出硬限制为 100MB。封面引用、缩略图 Blob 和无限层级分类关系已纳入过渡修复。ZIP64 流式/分卷引擎尚未接入；不得将 100MB 以上备份、20GB 容量或大文件恢复视为已支持。
