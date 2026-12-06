# 存储策略

- 数据库：IndexedDB `shicang_library`。
- 对象仓库：records、assets、categories、tags、meta。
- 记录与附件分离，附件以 Blob 存储。
- PWA 安装不会将数据同步到其他设备；同源浏览器站点数据通常共享，但清除站点数据可能造成永久损失。
- `navigator.storage.persist()` 仅请求浏览器尽量保留站点数据，不构成绝对保证。
- 存储配额因浏览器、设备、剩余空间和系统策略而异；统计 API 不一定可用。
- 不宣称支持 20GB。必须以目标设备的真实导入、导出和压力测试结果为准。
