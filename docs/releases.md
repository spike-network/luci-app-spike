# 发布 LuCI 在线更新包

首次安装和系统升级使用 **Build OpenWrt packages** 生成的 APK。已装好支持在线更新的
`spike-apply` 后，管理员可以在 LuCI 内单独更新管理界面，无需替换引擎。
界面版本保存在 `/usr/share/spike/luci-version`。在线更新不会更改 APK 数据库。
以后重新安装 APK 会把界面恢复到包内版本。

LuCI 默认用系统包数据库的修改时间区分浏览器缓存。为使单独更新也能生效，在线更新包、
SDK 和开发上传都会把 Spike 脚本和样式的内容摘要写入菜单。更新后重新打开页面即可
加载新资源。手工暂存文件时需使用 `python3 luci-app-spike/release.py menu` 的输出
作为菜单，并一起安装 `view/spike/entry.js`。

两个工作流都使用 GitHub 托管的 Ubuntu 24.04 运行器。APK 构建通过 Actions 缓存 SDK 压缩包，每次都先核对官方 SHA-256，再解压到本次任务的工作目录。

## 三种通道

基础版本由 `luci-app-spike/VERSION` 管理，与 Core 独立。升版时先修改这个文件并提交。

| 通道 | 触发 **Publish LuCI update** | 版本示例 |
|---|---|---|
| Stable | 推送与基础版本一致的标签 | `v0.1.0` |
| Beta | 在基础版本后追加 `-beta.N` 并推送标签 | `v0.1.0-beta.1` |
| Dev | 手动运行，选择目标分支和 `dev`，留空标签 | `v0.1.0-20261231195930-3dc506c7` |

已有标签也可以手动选择 `tag` 并输入完整标签发布。开发版按 UTC+8 在打包时生成一次
14 位时间戳，末尾是提交 SHA 的前 8 位。Beta 和 Dev 均为预发布，不会成为 Latest。
普通分支推送不触发发布。

工作流固定发布提交，编译简体中文目录，验证翻译和打包测试，上传全部资产后再公开草稿。
若发布时标签已移动或存在同名 Release，工作流停止。上传或核对失败时会尝试清理本次创建的草稿。
重新运行失败的发布任务可复用指向同一提交的开发标签。强制中断若留下草稿，应先检查并处理该草稿。
工作流不会移动已有标签，也不会覆盖或删除已有发布。

## 产物与本地核对

发布目录包含以下三个文件。

- `luci-app-spike-v<版本>-all.tar.gz` 只含界面脚本和样式、中文目录、菜单、ACL、
  rpcd 插件、UCI 跟踪声明和版本文件。所有成员都是普通文件，路径统一从
  `luci-app-spike-v<版本>-all/` 开始。包内没有安装脚本、服务脚本、配置或可执行引擎。
- `RELEASE-MANIFEST.json` 记录版本、标签、完整提交和 `luci-all` 目标的文件名与 SHA-256。
- `SHA256SUMS` 供人工核对归档。

以下命令只在本地生成开发包。需要干净的 LuCI 源码、Git、Python 3 和 `po2lmo`
（可用 `PO2LMO` 指定路径），输出目录必须尚不存在。

```sh
python3 scripts/test_luci_release.py
python3 luci-app-spike/release.py package dist --dev
(cd dist && sha256sum --check SHA256SUMS)
```

在标签对应的提交上可用 `--tag v0.1.0` 替代 `--dev`。
SDK 和 `scripts/upload.sh` 也会写入版本文件。干净的源码优先采用当前提交上的发布标签，
无标签时使用提交时间和 SHA。源码已修改或缺少 Git 元数据时显示基础版本加 `-local`。

**Build OpenWrt packages** 工作流从固定的 Core 提交构建初装包。两个架构的引擎均按
该提交时间生成开发版本号，确保切换到 Stable 后能检测到同一基础版本的正式发布。
