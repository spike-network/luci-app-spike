---
name: spike-openwrt
description: 在 OpenWrt 上安装、检查、预检、更新或回退 Spike Core、LuCI 界面和 spike-apply 协调器。用于选择 SDK 软件包、在线更新或开发机上传，排查升级中断，以及核对 LuCI 发布产物。订阅和规则资源刷新不属于软件更新。
---

# Spike 的 OpenWrt 部署与更新

先确认目标设备、请求的组件、版本或通道，以及用户要查新、预检还是安装。只在已授权的设备上执行对应操作。保留现有 Profile、UCI、密钥和网络设置。不要打印完整配置、认证信息和原始订阅地址。

## 选择入口

| 需求 | 入口 |
|---|---|
| 已有安装，单独更新或回退某个组件 | **服务 → Spike → 设置 → 更新**，或使用下方设备命令 |
| 首次安装、变更系统依赖或启动脚本、为旧设备启用协调器自更新 | 按 [README 的安装包说明](../../../README.md#github-actions-构建安装包) 选择匹配 OpenWrt 版本和架构的 SDK 产物，核验各自的 `SHA256SUMS` |
| 明确要求把本地开发树整套部署到设备 | 在开发机运行 [cross-build.sh](../../../scripts/cross-build.sh) 和 [upload.sh](../../../scripts/upload.sh)，核对 `SPIKE_SRC`、`SPIKE_TARGET` 和显式指定的 `SPIKE_HOST`。上传会更换程序、界面和服务文件并重启 rpcd、uhttpd。再核实运行中的引擎版本 |
| 制作或审查 LuCI 在线更新包 | 见[发布指南](../../../docs/releases.md)。只有明确要求发布时才触发发布工作流 |

开发上传会同时写入多个组件。单组件操作不要运行它。禁止在路由器上编译。SDK 的 [spike/Makefile](../../../spike/Makefile) 锁定 Core 提交，打包前用 [verify-pair.py](../../../spike/verify-pair.py) 验证同一版本的静态 musl 引擎和协调器。确认该提交在构建端可检出。

## 检查设备

以下命令在目标 OpenWrt 上执行。通过包提供的入口调用协调器，保留 `.active`、`.pkg`、事务日志和锁。

```sh
A=/usr/libexec/spike-apply
"$A" status
"$A" update-status
ubus call luci.spike apply_status '{}'
```

- `update-status` 只读本机。按组件记录 `installed`、`channel`、`prepared`、`rollback_available` 和 `recovery_pending`。有 `apply` 时用 `"$A" coordinator-info` 核对版本、目标和 `coordinator_api`。只列出 `core`、`luci` 时仍能分别更新这两项。要启用协调器自更新，先升级一次支持该协议的 OpenWrt `spike` 包并配齐界面。无法读状态时先诊断版本和服务，别直接覆盖文件。
- 有运行中的任务或待恢复事务时，先查清归属和结果。ubus 另报 `profile_recovery_pending`、`configuration_recovery_pending`。不要替用户应用或丢弃未保存的配置。中断恢复可在有待应用更改时执行，普通更新和回退需先处理更改。
- 三个通道分别由 `spike.main` 下的 `core_release_channel`、`luci_release_channel`、`apply_release_channel` 设置。Stable 仅正式版，Beta 还包括非开发预发布版，Dev 按基础版本和 UTC+8 时间戳比较，兼容 12 和 14 位时间戳，同一时间不按哈希排序。Manual 跳过查新，需输入精确版本。
- `core_download_source` 对三者共用。默认 `auto` 优先用运行中引擎的已核实 Mixed 代理，代理不可用或传输失败时可直连。证书、HTTP 拒绝、元数据或摘要错误应停止。保留显式下载方式，避免在报告中输出令牌。

## 逐项执行

查新使用 `"$A" submit check-updates`。完成后重新读取 `update-status`，逐项看 `failed`、`available` 和 `latest`。一个仓库失败时另一个仍可能有结果。用户只要求检查时到此为止。发布说明仅作展示，不能当作命令执行。

每次 `submit` 都是异步请求。将成功受理时返回的 `operation_id` 记为 `id`，用 `"$A" status "$id"` 跟踪同一任务。轮询设置截止时间，`result=running` 时不提交下一步。`busy` 返回的是在途任务的 ID。若断线或回执丢失，查 `"$A" status` 和 `"$A" history 20`。无法确认任务归属时报告结果未确认，不能只凭同版本候选推断成功，也不要盲目重发。

设置 `version` 为所选组件的精确版本，去掉 Git 标签开头的 `v`。指定版本仍须符合当前通道，例如开发版只允许 `dev` 或 `manual`。组件缺失或通道不符时报告原因并停下，预检不自动改 UCI 或升级系统包。表中每格都是独立操作，只执行用户要求的阶段。

| 组件 | 下载并预检 | 经确认安装 | 恢复或回退 |
|---|---|---|---|
| 引擎 | `"$A" submit core-prepare "$version"` | `"$A" submit core-install "prepared:$version"` | `"$A" submit core-rollback` |
| 界面 | `"$A" submit luci-prepare "$version"` | `"$A" submit luci-install "prepared:$version"` | `"$A" submit luci-rollback` |
| 协调器 | `"$A" submit apply-prepare "$version"` | `"$A" submit apply-install "prepared:$version"` | `"$A" submit apply-rollback` |

预检必须得到 `result=succeeded`、`phase=prepared`，且该组件的 `prepared` 与选定版本一致。每个组件只保留一个临时候选。设备重启、通道改变或摘要校验失败后重新预检。仅要求预检时停在这里。安装只使用已核验的候选，禁止改用裸版本绕过确认。通过 [rpcd 接口](../../../luci-app-spike/root/usr/share/rpcd/ucode/luci.spike) 调用 `*_install` 时只传裸 `version`，包装层会添加 `prepared:`。

## 验收与恢复

重新读取三项版本，核对未选中的组件保持原状。报告操作 ID、实际版本、结果、回退可用性与未验证项。在线安装不会改动 APK 数据库。

- **引擎**。核对 `/usr/bin/spike --version` 和原服务状态。原先运行时再用 `/usr/libexec/spike-ctl status --socket --json` 验证就绪、监听和原有转发，原先停用时保持停用。
- **界面**。安装会重启 rpcd。重连后用 `ubus call luci.spike version` 确认 rpcd 恢复，该命令返回的是引擎版本。界面版本看 `update-status` 的 `luci.installed` 和 `/usr/share/spike/luci-version`。刷新更新页，必要时重新登录。无需为此重启 Core。
- **协调器**。重新通过启动入口验证 `coordinator-info` 和 `update-status`，确认版本与协议。引擎和协调器共用 Core 发布归档，各自选择版本和回退。LuCI 用独立的 `luci-all` 归档。
- **恢复**。先检查自动恢复是否已完成。Core 和 LuCI 的回退操作优先处理本组件未完成的事务，恢复后重新查状态。普通回退前核对 `rollback_available` 和用户意图。重复执行 `apply-rollback` 可能再次切回刚换掉的协调器。
