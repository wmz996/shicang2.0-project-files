# shicang2.0-project-files

「米仓」（原拾藏）个人资料库的源码与备份仓库。

## 当前版本：4.1.0

目录：`拾藏项目/完整项目/shicang-v4.0.0/`

- 重做存储：附件元数据与二进制分离，解决打开就卡死。
- 修正离线缓存：导航网络优先，更新后不会再被旧缓存锁死。
- 恢复搜索框下方的自定义快捷入口，可由分类一键生成。
- 4.1 修复真机反馈：编辑页滑不到保存、清空数据/回收站失效、视频无封面；分类无限分层、标签两行滑动、头像自定义、重名提醒。
- 导出支持整库单包、分卷、所选记录、仅数据 JSON，并支持系统分享到网盘 App。
- 说明中心改为设置内弹层，可下载 Markdown。


## 直接使用（不用装任何东西）

- 在线打开（手机、电脑浏览器都行）：https://wmz996.github.io/shicang2.0-project-files/
- 下载整包：[shicang-4.1.0.zip](https://github.com/wmz996/shicang2.0-project-files/releases/download/v4.1.0/shicang-4.1.0.zip)

整包解压后 `index.html` 就在最外层，所以也可以直接把 zip 拖到 [app.netlify.com/drop](https://app.netlify.com/drop) 得到自己的网址，或用任意静态服务器打开。数据全部存在浏览器本地（IndexedDB），不上传任何服务器。

本地运行：

```bash
cd 拾藏项目/完整项目/shicang-v4.0.0
python3 -m http.server 8000
```

然后打开 http://localhost:8000/ 。详细说明见该目录的 `README.md`、`CHANGELOG.md`、`docs/`。

## 上一版

`拾藏项目/完整项目/shicang-v020/`（0.2.0）保持原样，供对照与回退。根目录的 `拾藏_0.2.0_完整项目.zip` 是原始打包。

## 项目协作与开发档案

以下规则和工作日志适用于整个仓库及所有版本，不属于某个版本目录：

- [项目长期规则](PROJECT_RULES.md)：产品、架构、数据兼容、跨端、隐私、开发流程与验收纪律。
- [项目总工作日志](WORK_LOG.md)：按时间追加需求、方案、修改、失败、回退、暂缓和验收结果。
- 版本内详细档案：进入对应版本目录查看 `STATUS.md`、`CHANGELOG.md`、`AUDIT_HANDOFF.md` 和 `docs/PROJECT_LOG.md`。

任何新对话、AI 或开发者接手前，先读取根目录规则与总工作日志，再核对目标分支和版本内档案。根目录规则优先于版本目录内的旧说明。
