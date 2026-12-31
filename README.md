# luci-app-spike

OpenWrt 上的 [Spike](https://github.com/spike-network/spike) 服务与 LuCI 界面。

Spike 是 Linux 优先的无头兼容 Profile 运行时。这份 feed 不另做一套节点/规则格式：策略仍是兼容格式的 `.conf`，UCI 保存进程、监听、capture、网关等运维参数，以及可选的 `[General]` 运行时覆盖项。

## 包

| 包 | 作用 |
|----|------|
| `spike` | 二进制、procd、UCI、目录、Control API 包装 |
| `luci-app-spike` | LuCI：状态、服务、Profile、组、连接、诊断、日志 |

架构限制：上游正式发布物是 `x86_64-unknown-linux-musl` 与 `aarch64-unknown-linux-musl` 静态包。MIPS / armv7 需要自行交叉编译。

## GitHub Actions 构建安装包

仓库内的 **Build OpenWrt packages** workflow 使用 OpenWrt 官方 SDK 构建可安装包，不在路由器或 SDK 中编译 Rust。它默认构建当前官方 `25.12.5`，并允许在手工触发时指定任意不低于 `25.04` 的后续版本。

OpenWrt 没有发布 `25.04` 版本线；这里的 `25.04+` 是最低版本约束，当前第一个满足约束的正式版本线是 `25.12`。OpenWrt package ABI 与目标平台相关，不能把一个 SDK 的产物描述成对所有未来版本通用；升级 OpenWrt 后应为对应版本重新运行 workflow。

构建矩阵：

| OpenWrt target | 包架构 | Spike core |
|----------------|--------|------------|
| `armsr/armv8` | `aarch64_generic` | `aarch64-unknown-linux-musl` |
| `x86/64` | `x86_64` | `x86_64-unknown-linux-musl` |

运行方式：

1. 打开 **Actions → Build OpenWrt packages → Run workflow**。
2. 保持默认 OpenWrt 版本，或填写一个不低于 `25.04` 且在官方 `downloads.openwrt.org` 中存在 SDK 的版本。
3. 下载与设备架构匹配的 `openwrt-<version>-spike-<arch>` artifact，以及架构无关的 `openwrt-<version>-luci-all` artifact。
4. 分别校验两个 artifact 内的 `SHA256SUMS`，再把 `spike` 和 `luci-app-spike` 两个 `.apk` 包一起安装。

OpenWrt `25.12+` 使用 APK 包管理器：

```sh
sha256sum -c SHA256SUMS
apk add --allow-untrusted ./spike-*.apk ./luci-app-spike-*.apk
/etc/init.d/rpcd restart
/etc/init.d/uhttpd restart
```

workflow 从 `spike/Makefile` 读取完整的 `SPIKE_CORE_REVISION` 提交号。两个架构都检出该提交，核对 Git HEAD 和工作区，再在 Linux 构建机上用同一次 `cargo zigbuild --locked` 生成 `spike` 与 `spike-apply`。若 `spike-network/spike` 对 workflow 不可见，在仓库 Actions secrets 中配置有源码读取权限的只读 `SPIKE_RELEASE_TOKEN`。更新版本时，先确保该提交在 Core 仓库可检出，再更新提交号和包版本。

每个架构各自计算两个产物的 SHA-256。复制到 SDK 后和打包暂存时都会核对摘要，并校验引擎版本中的提交号。打包前还会检查目标架构和静态链接，运行 `api-info` 核对本地控制面能力，用临时 YAML 测试协调器的 `profile-text` 和引擎的 `check --compat`。跨架构检查通过 QEMU 用户态执行。

workflow 只接受手工触发，避免每次 push 重复下载 SDK。SDK archive 也会依据 OpenWrt 官方 `sha256sums` 校验；两个 artifact 仅包含 `.apk` 安装包，并各自附带对应的 `SHA256SUMS`。

## 加入 feeds

```text
src-git spike https://github.com/spike-network/luci-app-spike.git
```

```sh
./scripts/feeds update spike
./scripts/feeds install luci-app-spike
make menuconfig   # LuCI -> Applications -> luci-app-spike
```

`luci-app-spike` 依赖 `spike`。

## 二进制只在开发机交叉编译

**禁止在 OpenWrt 上编译 Spike。** 路由器没有 Rust/Node 工具链，也不该放源码。流程永远是：本机 `aarch64-unknown-linux-musl`（或 x86_64 musl）静态交叉编译 → 再上传。

针对 NanoPi R4S 这类设备：

```sh
# 1. 本机交叉编译，产物写入 spike/files/bin/
./scripts/cross-build.sh

# 2. 本机通过 rsync/SSH 上传到路由器；SPIKE_HOST 必须显式指定
SPIKE_HOST=root@openwrt.lan ./scripts/upload.sh

# 如需 HTTP CONNECT 代理，再显式设置 SPIKE_PROXY
SPIKE_HOST=root@openwrt.lan SPIKE_PROXY=proxy.example.test:8080 ./scripts/upload.sh
```

路由器已装 `rsync` 时，后续改 LuCI / init 只传差量即可。不会 `--delete` 整个根目录，用户的 `Default.conf` 不会被清掉。SSH 使用本机正常的 known_hosts 校验；目标和可选代理均由环境显式提供，不在仓库内保存开发环境地址。

`cross-build.sh` 从同一次构建生成 `spike` 和 `spike-apply`。默认使用相邻的 `spike-core`，用 `SPIKE_SRC` 选择包含协调器的 worktree，用 `SPIKE_OUT_DIR` 指定输出目录。检测到 `/etc/openwrt_release` 时脚本会退出。`upload.sh` 只传已经编好的 musl 文件，远程不跑 `cargo` / `make`。

包安装与上传都要求配对的协调器。上传时默认从 `SPIKE_BIN` 的同目录取 `spike-apply`，也可用 `SPIKE_APPLY_BIN` 指定。协调器在生命周期锁下激活。包安装遇到忙碌时每秒重试一次，最多等待 60 秒。发现待恢复日志时立即报错。包升级的激活若被拒绝，引擎已是新版本，协调器仍是旧版本，这个组合可以继续使用，完成操作或恢复后重新安装即可。

`node scripts/test_upload.mjs` 在本机空目录执行上传流程，SSH/rsync 均使用桩，
不会连接设备。它将 staging 与实际 Core package install recipe 及 LuCI 静态文件
逐项比较，检查内容、可执行权限、页面依赖和 procd 命令，包括 gateway guard、
任务 helper 与 sysupgrade 保留清单。上传使用默认配置副本，不覆盖已有 UCI；
`uci-defaults` 属于包安装钩子，不随开发上传安装或执行。此测试不替代真实设备升级验收。

OpenWrt 包的 `Build/Compile` 为空：feed 只打包预置二进制，不在 buildroot 里编 Rust。

SDK 主机需要 Python 3、GNU `readelf`，以及跨架构时对应的 `qemu-aarch64` 或 `qemu-x86_64`。打包检查会执行两个目标程序，请只使用可信输入。构建时按以下顺序查找文件。

1. 用 `make package/spike/compile SPIKE_LOCAL_BIN=/abs/path/to/spike` 指定引擎，默认取同目录的 `spike-apply`，可用 `SPIKE_LOCAL_APPLY_BIN` 指定。
2. 使用 `spike/files/bin/` 下预先交叉编译的 `spike` 与 `spike-apply`。开发构建允许使用自己的源码提交。要复现 CI 的提交与摘要检查，需同时传入两个文件对应的 `SPIKE_CORE_SHA256` 和 `SPIKE_APPLY_SHA256`。
3. 仅在显式传入 `SPIKE_VERSION` 和该架构归档的 `SPIKE_SHA256` 时，才会下载对应 GitHub Release 的 musl 归档。先核对发布清单及归档是否包含配套的两个文件。缺少本地文件且未指定已核实的归档时，构建会提示先在开发机上运行 `scripts/cross-build.sh`。

从本机 Spike 仓库打包 musl 静态文件：

```sh
# 在 ~/Projects/spike 构建对应架构后：
mkdir -p spike/files/bin
cp /path/to/spike spike/files/bin/spike
cp /path/to/spike-apply spike/files/bin/spike-apply
```

OpenWrt 目标一般是 musl。不要把 macOS 或 glibc 主机二进制塞进去。

## 使用

1. 安装后打开 **服务 → Spike**。
2. 在 **Profiles** 上传或粘贴兼容格式的 `.conf`，或添加 HTTPS 订阅。
3. 在 **Profiles** 选择活动 Profile，在 **设置 → 常规** 配置监听器混合端口，capture 模式位于 **设置 → 网关**。
4. 启用并保存。显式代理默认 `0.0.0.0:6152`；Profile 示例已打开 `proxy-restricted-to-lan`。

### `[General]` 运行时覆盖

渲染必须成功读取原始 Profile；源文件丢失、不是普通文件或读取失败时，操作明确失败，
不会把只有默认 General 设置的残缺候选当作成功结果。

启动、预检和回滚均从 `/etc/spike/profiles/` 解析相对引用。草稿和候选用临时私有文件，正式生效文件为 `.spike-effective`，不会出现在可选 Profile 中。旧快照在重新应用或重启时按新路径恢复。旧版本的 `/etc/spike/effective.conf` 不再用于启动。

上传和订阅保留原文。启动和应用时，协调器先按 Core 的格式识别规则将 YAML 转成私有 INI 副本，再仅在 General 中覆盖监听、LAN 和 DNS 设置。其他分区的同名策略保持不变。

**设置 → 常规 → 高级**可以添加有序的 `key=value` 列表。覆盖只写入 `/etc/spike/profiles/.spike-effective`，不会修改上传或订阅得到的原始 Profile；同名原始键会被替换，未知或非法值由 `spike check` 在事务提交前拒绝。listener 相关键由专用 UCI 字段管理，LAN 限制与 DNS 劫持在对应安全/capture 模式启用时优先于通用覆盖。

### Capture

| 模式 | Spike 参数 | 说明 |
|------|------------|------|
| 仅显式代理 | mixed/HTTP/SOCKS | 局域网客户端填网关 `6152` |
| TUN | `--tun --tun-auto-route` | Spike 管 TUN 和策略路由 |
| TPROXY | `--tproxy-port --tproxy-mode managed --tproxy-dns-redirect-port 5353` | Spike 管 nft/route，并在 owner table 内劫持标准 DNS 到专用 listener |
| LAN 网关 | `--gateway-interface br-lan` | 接纳 LAN 转发源；可另开 IP forwarding |

网关页预检通过 rpcd 读取当前 LuCI 会话暂存的设置和有序客户端策略。预检在私有副本上检查网关接口和客户端网段，不会提交 UCI。TUN 接纳 LAN 客户端时必须启用自动路由，托管 TPROXY 的监听端口必须避开 DNS 重定向使用的 5353。预检失败时保留当前运行实例。

Spike 不修改宿主 FORWARD 默认策略。TUN 网关会额外建 `inet spike_fw`，放行 LAN ↔ `spike0` 并 redirect DNS。TPROXY managed 的转发流量 capture 由 Spike 自己的 owner-scoped table 负责，`inet spike_fw` 仅补充发往路由器本机 53 端口的 DNS redirect，LuCI 不重复创建 TPROXY 捕获规则。

TUN/TPROXY 下的 **DNS response mode** 默认保留 Profile 的 `always-real-ip`。选择 **Fake IP** 会只在运行时副本移除该键；选择 **Redir host** 会注入 `always-real-ip = *`，让客户端取得真实地址，同时由 Core 保存短期、按客户端隔离的域名映射。上传或订阅得到的原始 Profile 始终不被修改。

公开 listener 必须通过环境变量 `SPIKE_PROXY_AUTH` 配置代理鉴权或在 Profile 里启用 `proxy-restricted-to-lan=true`。LuCI 通过私有 Unix 套接字 `/run/spike/control.sock` 管理服务。默认关闭 TCP 控制端口，即使 Profile 声明了控制地址也不会监听 TCP。需要本机 TCP 客户端时，在**常规 → 监听器**启用 TCP Control API，设置访问令牌并选择回环地址 `127.0.0.1` 或 `::1`，端口默认 6153。令牌保存在路由器的 UCI 配置内，启动时通过环境变量传递。

**Doctor** 在服务运行时检查已应用快照和实际生效的 Profile，首次启动尚无快照时依据本代运行进程参数和生效文件摘要检查。服务停止时检查已保存配置生成的候选。诊断与网关预检都会传入监听覆盖项。只有进程、可执行文件和启动代次一致时，才允许该实例持有的对应监听地址。其他程序占用端口仍会报告冲突。

## LuCI 页面

| 一级入口 | 页面与能力 |
|----------|------------|
| 概览 | 服务启停、配置一致性、运行指标、listener、outbound mode 和活动操作 |
| 策略 | 搜索与切换策略组、智能 hidden 展示、可恢复异步延迟测试 |
| 流量 | 实时/最近连接、kill，以及按 MAC/IP 聚合的 LAN 客户端流量和 `SRC-IP` 策略 |
| Profiles | `.conf` 编辑、订阅生命周期、Provider 刷新和 Profile module 管理 |
| 设置 | 基础服务参数、透明网关向导与 preflight、Core、LuCI 和 spike-apply 的独立更新与回退 |
| 排障 | Doctor、事件、日志、DNS、策略探测、吞吐测试、信息面板、事务历史、脚本执行和脱敏支持包 |

旧版页面 URL 保留为隐藏别名，会跳转到新的分组路径。

**流量 → 连接** 的详情展开状态会在自动刷新、筛选和连接结束转入最近记录时保留；手动收起后保持收起，记录移出历史后清理该状态。

**Profiles → 校验草稿**在校验失败时给出可用的行号。对能识别的文件解析、策略引用、重名、代理和规则错误，页面会提示检查哪些内容。无法识别的错误只显示校验失败。校验结果不返回原始诊断、配置内容、文件路径或凭据。

**Profiles → Providers** 中的每条资源独立排队、下载和应用；更新一条时，其他空闲资源仍可单独更新。
只要还有空闲资源，**全部更新**就保持可用；它会更新所有空闲资源，并加入正在进行的更新，不重复获取。
排队时显示“等待中…”，下载或应用时显示“更新中…”；新内容进入运行配置后，才显示约 3 秒的“已更新”，
随后恢复常态并显示新的更新时间。失败原因保留在对应资源行，直到该资源后续更新成功。
更新期间页面自动同步状态；所有资源空闲且本页发起的请求结束后停止轮询。关闭页面不会中断 Core 中的更新。

策略页的当前延迟以 Core 返回的同名 `member_info` 为准，包括清空后的无记录状态；
历史测速任务不能覆盖当前健康状态。查询失败保留最后一次成功状态，并在后续轮询重试。
仅缺少对应成员元数据的旧版 API 使用任务结果作为展示回退。

`node scripts/test_group_health_browser.mjs` 使用独立 Chromium context、离线 LuCI
预览和合成 API 验证实际页面的历史隔离、进度刷新、失败恢复和选组联动，不连接设备。
运行环境需已安装 Playwright 与 Chromium；若 Playwright 不在本仓库的模块搜索路径中，
可用 `PLAYWRIGHT_MODULE` 指定其 `index.mjs` 的绝对路径。此测试不替代原生 rpcd/procd 验收。

### 近期界面能力说明

- **UI25**：策略页“测试匹配的组”会按隐藏组/搜索条件截取组名，再逐组提交完整组任务，
  不会缩减为搜索后的成员。队列最多一个当前组，跳过已有活动任务，支持启动阶段取消。
  启动回执不明或连续三次查询失败会暂停；重试只读原任务，停止观察需要确认，不伪造
  终态、不重新提交。请求通过现有 RPC 路径附带运行时绑定；配置版本变化、重新打开页面
  或离开页面会停止后续排队，已接受的任务仍在 Core 任务历史中。原有单组调用保持兼容。
- **UI24**：故障排查 → 策略探测可选择 1–16 个已知策略，对用户填写的 HTTP/HTTPS URL
  进行临时探测；不会修改配置或永久测速 URL。读取列表不发探测，执行时绑定运行时，
  逐项显示成功、失败、缺失与延迟；错误只显示安全提示，旧页面和已关闭页面不接收迟到结果。
- **UI23**：故障排查 → 吞吐测试支持按策略上传/下载，展示字节与速率进度、待启动取消、
  最近任务观察及最多三次状态查询重试。回执不明不会自动重发；忘记请求和停止观察均
  需确认，停止观察不会取消 Core 任务或伪造终态。离开页面后停止观察，Core 任务仍有界运行。
  启动、查询、取消及 Panel 刷新都传入运行时前置条件，避免重启后数值 ID 复用。
- **UI22**：故障排查 → 信息面板展示当前配置的静态/脚本只读内容，只有脚本面板可
  手动刷新。打开页面与重新读取列表不会执行脚本；失败保留上次内容，配置版本
  变化或运行时变化时丢弃迟到结果，仅重新查询列表、不重放脚本。
  RPC 在请求前后只读检查事件命名空间，刷新需要独立写权限。
- **UI21**：事件推荐动作可直达概览、策略、外部资源、配置文件、连接、诊断及日志/
  事件页面。目标使用固定本地路由；未知目标只保留动作说明，不执行任意 URL。
- **UI20**：运行日志与事件支持暂停观察、本地清空、时间排序和筛选后记录的
  JSONL/Text 导出。后台仍维护最多 500 条记录，暂停时清空不会隐藏尚未看见的
  新记录；运行时命名空间变化时丢弃旧快照。运行日志可同时包含和排除关键字。
  服务生命周期日志的永久删除仍须确认，支持包仍独立脱敏。

### 配置生效模型

LuCI 管理的 Core 实例固定使用 `--no-profile-watch`。Core 不会因为 Profile、
本地 include 或 module 文件被写入就自行重载；`/etc/spike/profiles/.spike-effective` 只由
`spike-apply` 事务生成、校验和提交。

- **概览 → 应用配置**会合并当前 Profile 与已保存的 LuCI 选项，校验候选配置，
  然后按 Core 的 reload preview 选择热重载或完整重启。
- Profile 编辑器的**保存并应用**、LuCI 的**保存并应用**以及已启用的定时订阅更新，
  都通过同一个事务入口；定时订阅属于用户预先授权的自动应用。
- **重启服务**只让 procd 以最后一次成功应用的命令行和 `.spike-effective` 重建进程，
  不会顺带应用待处理的 Profile 变更。
- LAN 接口事件只协调网关防火墙，不生成配置或重载 Core。

新事务在准备时冻结已保存的 UCI；校验、启动参数、订阅计划与快照提交使用同一份
输入。准备后再次保存的选项保持待应用，不会被本次操作纳入已应用快照。
应用失败时恢复旧的运行配置、生成模块与订阅计划，**不覆盖已保存的 UCI**；
失败候选及后来保存的选项仍可编辑后再次应用。启动/停止操作未提交成功的
`enabled` 暂存修改仍会撤销。旧版本遗留的恢复记录继续按其原合同恢复 UCI，
新版本配置与 Profile 恢复记录使用版本 2，跨进程恢复同样保留已保存选项。

Core 更新有完整已应用快照时，预检使用该快照的 UCI，并在原 `.spike-effective`
位置校验同一份 Profile，以保留相对依赖的解析位置，不重新渲染待应用的 Profile。
若 live 文件已偏离快照，更新明确失败；需先恢复已应用配置再重试。
运行中的服务缺少完整快照时拒绝更新，需先成功应用配置；首次安装且服务未运行时，
预检使用冻结的待应用配置，安装不会顺带启动服务。

概览页的生命周期请求只有取得已接受的 operation ID 后才刷新页面。
`busy` 表示本次请求未提交，不能把其他操作视为本次请求已受理；
该响应不触发自动重试或页面刷新。缺少 operation ID、服务拒绝和连接失败
同样保留当前页面并显示错误。
`node scripts/test_status_admission.mjs` 覆盖启动、停止、重启、应用及两种恢复
入口的成功、忙碌、缺失 ID 和失败响应。

概览页会比较上次成功应用的 UCI 状态，并为活动 Profile、本地 `#!include`、
本地 module 和已安装的远程 module 副本计算依赖指纹。直接在文件系统修改这些
来源后，页面会显示配置待应用；修改非活动 Profile 不会产生误报。

已应用的 UCI、effective Profile 和两类指纹保存在私有的
`/etc/spike/control/active.snapshot` 中，以完整归档的一次原子替换提交。
该目录与 `/etc/spike/cache` 都在持久存储上，重启后启动仍使用已应用快照，
远程资源缓存也可在网络就绪前供 Core 使用；`/var/lib/spike` 只保存 Core
运行时状态，重启后可丢失。
事务回滚、已应用配置重启和配置差异查询都先读取固定的一份快照，不逐个读取
可能已经换代的文件。归档写入失败不会覆盖旧基线；已有散文件只用于首次升级
读取，新归档损坏时会明确报错，不会自动使用陈旧的散文件。
已应用配置处于禁用状态且尚未生成 effective Profile 时，启动仍以该快照的
启用开关为准，不退回读取待应用 UCI；没有任何已应用基线的首次启动才使用当前配置。
新快照还原子包含可选的 `active.operation.json`，将配置提交与 operation ID
关联；旧格式没有该记录也仍可读取。配置已提交但最终状态写入失败时，退出
处理和只读查询可确认对应操作的结果，不因状态写入失败再次重载或撤销配置。
这个标识只证明配置提交；订阅更新和回退还须有对应的缓存完成标记，才算整体成功。

LAN 客户端规则在候选目录生成模块，正文摘要写入候选 Profile；修改 policy、
源地址、顺序或删除最后一条规则都会参与 reload 判定，内容不变则不强制重载。
生成和校验候选不会覆盖活动模块。应用时发布候选依赖，已应用快照同时保存模块
正文并验证摘要；失败回滚及重启已应用配置时恢复同一份模块，而非重新消费待应用 UCI。
主文件引用正文 SHA-256 命名的固定模块，发布新版本不会覆盖旧主文件引用的内容；
内部暂存副本不遮蔽升级前的已安装模块。管理目录是私有生成物，不应从其他手工
维护的 Profile 引用其版本文件；导出及回滚需要同时保留主配置和对应模块正文。

本地二进制的 `spike api-info` 和所有正在运行的 Spike 程序都声明
`client_policy_read_lease: 1` 时，生成 `.spike-client-policies-v1/` 引用。
Linux 通过 `/proc/<pid>/exe api-info` 检查运行映像，而不是将磁盘上的新二进制
当作运行中的旧进程，也不依赖可能尚未应用的 API 地址。缺少能力、无法检查或
检查期间进程集合变化时，新的候选退回不会回收旧版本的 `.spike-client-policies/`
格式；旧目录不会因升级被自动删除。

事务中的所有格式（包括删除最后一条规则后的无模块配置）激活与快照回滚共用
`.spike-publication/writer.lock`，一直持有到主文件原子替换结束；生成目录还持有
各自的正文发布锁，回收另需获得 Core 读租约的独占锁。不同格式不会越过彼此
替换主文件。回收保留当前主文件和本次候选的模块，回滚从已应用快照重新发布正文。
没有读者占用时，连续更新通常只保留当前和前一版本。正在加载旧配置的 Core
会延缓回收；最多保留 64 个版本，达到上限时拒绝新内容，直到读者结束后重试。
已初始化目录的锁文件丢失时明确失败，不会换一个锁 inode 后继续发布或回收。
初始化标记本身也通过暂存及原子替换写入，首次写入失败后可在原锁上重试。

desired 模式启动先在受独立锁保护的 `runtime-dir/startup-profile` 中完成渲染，
再调用相同的配置发布入口；渲染失败不会覆盖或删除 live 主文件与模块。
启动渲染的 General override 暂存也位于这个目录中；被中断后，下一个持锁
启动会清理整份遗留暂存。DNS 模式读取本次已加载的配置，而不是重新查询待应用 UCI。
启动检查仍在发布后的原 live 路径执行，以保留相对依赖的解析位置；这不代表
检查失败后的完整启动事务回滚、或所有启动中断场景已经完成验收。

网关启动参数另存为私有的 `runtime-dir/service-context.json`，由本次已经加载的
配置生成，包含独立启动代号、开关、capture 模式和接口。guard、firewall include
与应用就绪检查读取这份完整记录，不读取待应用的网关 UCI。规则修改与上下文发布
共用锁；旧代 guard 不能修改新代规则或就绪标记，stopping 标记仍立即撤销转发。
就绪标记同时记录启动代号和 Core namespace。guard 的就绪请求固定进程身份，
在规则修改前、写入标记前重新核对；应用等待也要求响应、当前进程与标记一致。
同一启动代号下的 Core respawn 需要重新检查和建立标记，不沿用上一进程的就绪响应。
规则修改或清理之前先撤销旧就绪标记；失败会继续重试，不保留旧成功标记。
stopping 状态也会使应用就绪检查失败，即使 Core 尚未退出、API 仍能返回响应。
capture 恢复也在相同锁下重新校验启动代号，避免旧 guard 的延迟失败响应触发
新代恢复。Core 根据 Profile 路径与所有权日志恢复，不重新解析 Profile 内容；
存活 Core 持有的日志锁仍阻止清理其资源。
直接更新这些脚本后需要完整重启服务建立上下文，不能让新脚本接管没有上下文的旧进程。
JSON 写入使用 OpenWrt `jshn`，正式包和直接上传都检查该依赖。
Core 必须提供 `local_client_config: 1` 和 `runtime_precondition: 1` 能力；启动和
Core 安装/回滚的候选校验会拒绝不支持的二进制。服务显式启用 Core 的私有客户端
配置输出，并传入相同启动代号。HTTP helper 与 LuCI 原生 CLI 调用使用其中实际解析的
认证和 socket，不再解析可能已改变的 `.spike-effective`。请求携带 Core 进程 namespace；
重启后旧 namespace 返回 `412`，不自动重放到新进程或默认 TCP 地址。
热重载事务在激活候选前固定启动代号和进程 namespace，预览、reload 与补偿
reload 均使用这一身份，并在请求前后重新核对。进程被替换或进入 stopping 时，
迟到的成功响应不能用于提交已应用状态；补偿也不会转向新进程。此时即使文件
已恢复，仍明确报告回滚失败，不把文件恢复当作新进程的运行快照已恢复。
`control.sock.client.json` 包含明文凭据、权限为 `0600`，不得纳入日志、诊断或备份公开内容。
手工诊断仍可显式设置 `SPIKE_SOCKET` 或 `SPIKE_API_URL`，搭配 `SPIKE_API_BEARER`；
这属于显式连接，不会读取 managed 上下文，也不会在两个地址间自动重试。
完整候选启动交接、失败回滚同代及设备真实转发仍需联合验收，不能仅凭 guard ready
判定整个配置事务已经完成。

每份模块正文上限 1 MiB，复制最多读取上限加一字节；版本正文、内部模块副本和
受锁保护的主文件使用固定暂存槽位，中断后的下一位持锁发布者会清理遗留暂存。
内部副本替换也必须持有同一发布锁，不产生按 PID 累积的临时副本。正式包依赖
OpenWrt 的 `flock` 包，直接上传前也会检查它。旧格式保留 64 版本上限及复用，
但不具备完成版本回收，旧 Core 必须升级后才可使用新格式的持续回收。
以 `SPIKE_APPLY_TEST_BIN` 指向本地 Rust `spike-apply` 的绝对路径后，
`sh scripts/check.sh` 运行 LuCI 门禁，`python3 scripts/test_client_policy_transaction.py`
覆盖生成、分类和快照回滚；
设置 `SPIKE_TEST_BIN` 为本地 Spike 可执行文件的绝对路径，还会用独立进程及
Unix socket 验证真实 reload、路由结果，以及 CLI 等待远程 include 时延缓回收。
本地测试也覆盖超过 64 次更新、进程中断和快照重建；运行映像检查使用隔离的
proc 路径 fixture。这不替代原生 OpenWrt 进程/锁工具和客户端实际转发验收。

在 Core 仓库运行 `cargo test -p spike-apply` 可以验证活动快照、状态投影和持久路径。
生命周期测试也覆盖内核锁受理、进程交接、拒绝错误描述符和 TERM/INT/HUP 退出。
Rust worker 测试在隔离目录中注入缺失输入、非普通文件和发布锁故障，检查旧快照、
回滚结果与 worker 清理。测试也覆盖读取期间换代、损坏归档和旧格式。
OpenWrt 上的 rpcd/procd、掉电恢复和网关转发仍需实机验收。
`python3 scripts/test_configuration_recovery.py` 调用 Rust worker，覆盖无变更、停止、启动、重启和热重载路径的
快照与终态写入故障，以及原子提交后、保存函数返回前的终止信号。
提交前的可捕获信号尝试恢复旧运行配置；提交后只补记状态，不重复应用配置。
start/stop 写入 UCI 失败会撤销本次暂存的 enabled 修改，撤销失败明确报告。
Rust 状态投影测试检查状态写入失败、锁所有权、SIGKILL、
终态读取竞态和损坏记录。只读查询不会修复文件或启动服务；没有可信终态的
已退出任务显示为 interrupted/failed。这不代表 SIGKILL 或掉电后的自动恢复。

订阅更新和回退将缓存轮换所需的旧 Profile 和元数据随快照保存。只有缓存文件全部
写入后才记录完成并报告成功；失败会保留快照里的恢复数据。后续事务先补完
未完成的缓存轮换，同一订阅的同类操作重试只完成该收尾，不再次下载或应用运行时。
只做收尾的新操作保存与原操作的关联；即使最终状态写入失败，也须同时验证
该关联及缓存完成标记才能确认成功，不把意向记录当作完成证明。
缓存完成后，在有界操作历史中保存原任务及收尾任务的已确认结果；后续配置提交
或订阅更新不会因覆盖当前快照、缓存标记而把已完成任务重新显示为中断失败。
回退会清除与较新下载版本对应的 ETag/Last-Modified，避免旧 Profile 因 304
响应而跳过更新。Core 仓库的 `cargo test -p spike-apply` 覆盖缓存写入故障、
无效恢复数据、操作清理后恢复，以及 Rust worker 的延后完成和重试。

订阅下载先验证响应正文，将候选 Profile、ETag、Last-Modified 和流量元数据
写入操作的私有暂存目录，不直接替换正式 Profile 或缓存。应用入口校验暂存
元数据后安装候选，运行时拒绝或快照提交失败会回滚 Profile，不轮换旧缓存；
只有快照提交后才进行缓存收尾。失败尝试可更新诊断时间和结果，但不覆盖旧的
下载条件、摘要、成功时间或回退副本。校验器按订阅 ID、目标文件名和 URL 的
组合摘要保存。来源或目标变化、本地正文与上次提交的 SHA-256 不符、旧缓存缺少
组合摘要时，均重新下载完整正文。只接受条件请求返回的 304，并在提交前再次核对正文。
下载中断会终止脚本并清理临时响应头，不继续进入文件替换流程。
`python3 scripts/test_subscription_download.py` 使用隔离的下载与校验桩验证这些
下载边界。`python3 scripts/test_subscription_update.py` 串联实际下载脚本与 Rust worker，
以本地服务/API 桩覆盖应用拒绝、快照失败、缓存收尾失败及重试、首次下载、304、
提交前后中断和最终状态写入失败；这些测试不替代设备生命周期或掉电恢复验收。
测试也执行 worker 的 SIGKILL，覆盖提交前恢复旧 Profile/运行状态、提交后仅清理
Profile 恢复日志并补完缓存，以及后续提交不丢失已经确认的历史结果。
若订阅 worker 被强制终止后出现 **Recover Profile**，先完成该恢复，再重试订阅
操作。已经提交的配置不会撤销；重试只补完仍待处理的缓存，不重复应用运行时。

配置事务在修改文件或服务前，会在私有的
`/etc/spike/control/configuration-recovery` 保存恢复日志及完整旧基线。
worker 被强制终止后，新事务会被拒绝；在概览页选择 **Recover configuration**，
或执行 `/usr/libexec/spike-apply submit config-recover`，再查询返回的 operation ID。
恢复可能中断活动连接：未提交的事务还原旧配置与原运行状态，已经提交的事务
只完成结果记录和清理，不撤销新配置。恢复失败保留日志供重试；日志损坏、
与其他恢复日志冲突或活动快照已换代时明确失败，不覆盖另一代配置。

恢复副本独立于操作历史，即使临时历史目录已丢失仍能恢复。只有原事务和恢复
事务的终态都成功记录后才删除其恢复证据；查询本身不执行恢复或清理。
`python3 scripts/test_configuration_recovery.py` 运行实际 Rust worker 和合成服务，
覆盖 SIGKILL、状态写入失败、恢复重试、首次启动及保留无关 UCI 暂存项。
这些本地测试不替代目标设备上的 procd、转发及掉电持久性验收。

### 恢复失败的 Profile 操作

恢复运行状态可能重启服务并中断现有连接。Overview 出现 **Recover Profile**
时，确认后可重试；也可在设备上执行 `spike-apply submit profile-recover`。
已提交的文件保存、删除或配置变更只清理恢复状态，不会被反向撤销。

本地 `python3 scripts/test_profile_recovery.py` 通过 Rust worker 验证恢复与结果查询，
同时使用真实进程中断和已持久化的崩溃现场夹具。

修改 Profile 前，旧文件和恢复身份写入单份私有目录
`/etc/spike/control/profile-recovery`。恢复失败不会因操作历史清理而丢失
该副本；未解决时拒绝新的配置变更，避免覆盖唯一恢复基线。涉及运行时的恢复
还须恢复已应用配置及原运行状态，不能仅凭文件复制成功就报告完成。
Core 已有恢复日志时，其独立回退入口仍可用。

清理恢复目录前，仍被保留的操作历史会记录已确认的完成结果，避免状态发布失败
导致成功操作在后续恢复后变成未知。原保存任务被强制终止后，也会保留其
已回滚结果以及各次恢复任务的独立完成结果。恢复标记损坏时保留恢复目录并拒绝执行，
不会将无效标记视为未发生变更或已经完成。

`python3 scripts/test_profile_recovery.py` 直接运行隔离的 Profile worker，不依赖
订阅下载流程。测试覆盖备份及恢复 IO 失败、历史清理后的恢复、操作准入、
保存/新建/删除的 SIGKILL 边界、配置提交前后中断、恢复重试与结果保留，
以及服务启动/停止/就绪失败和损坏标记。文件操作使用实际临时文件，服务与
Profile 校验使用合成桩。
该机制不代表设备掉电或原生 rpcd/procd 验收已经通过。

### 在线更新

使用编码助手时，可参考仓库内的 [OpenWrt 部署与更新技能](.agents/skills/spike-openwrt/SKILL.md)，按组件核对版本、预检、安装和回退。

首次安装请使用 OpenWrt 的 `spike` 包及配套 LuCI。若更新页只列出 Core 和 LuCI，
仍可分别更新这两个组件。要启用 `spike-apply` 独立更新，需先升级一次 OpenWrt
的 `spike` 包。更早的协调器无法提供更新状态，页面仅保留原有的 Core 回滚入口。
发布过程见[界面发布指南](docs/releases.md)。

1. 在 **设置 → 更新** 分别选择 Core、LuCI 和 `spike-apply` 的通道，保存并应用。默认 Stable 仅查正式版，
   Beta 同时查正式版和非开发预发布版，Dev 只查带 UTC+8 时间戳和提交号的构建。
   Dev 兼容 12 位和 14 位时间戳。手动模式不查新，可输入不带 `v` 的精确版本。
   时间戳相同的开发版不按哈希判断新旧。
2. 点击 **检查更新** 查看各自的版本、发布时间与说明。可选进入本页时每天检查一次，
   默认关闭。检查不下载软件包，也不会自动安装。有待应用的 Spike 配置时会跳过自动检查，
   下次打开页面仍可检查。普通回退也需先处理待应用的更改，中断事务的恢复操作可直接执行。
3. 确认目标版本后点击 **下载并预检**。使用对应仓库的 `RELEASE-MANIFEST.json`
   验证标签、文件名、目标及归档 SHA-256。每个组件只保留一份临时候选，重启设备会清空。
4. 预检通过后，点击带版本号的安装按钮并确认。安装再次检查候选，失败时不会换用其他版本。

**LuCI 界面** 更新包含 JS、CSS、翻译、菜单、ACL 和 rpcd 模块。安装前检查路径、文件类型、
JSON 和 ucode 语法，保存原文件后逐项替换，清除 LuCI 缓存并重启 rpcd，检查管理接口可用性。
管理页面可能需要刷新或重新登录，Core 流量不受重启 rpcd 影响。更新失败自动恢复。
若恢复也失败，使用页面上的恢复按钮，或通过命令行运行
`/usr/libexec/spike-apply submit luci-rollback` 后用 `/usr/libexec/spike-apply status` 查看结果。
恢复会优先处理未完成事务，否则回退到上一个界面版本。界面更新不更改 APK 数据库，
不替换服务脚本或协调器。依赖和服务脚本的变更仍需安装系统包。

**spike-apply 协调器** 负责执行配置变更、更新和回退。它有独立的发布渠道
（`spike.main.apply_release_channel`，默认 `stable`）。在此组件下下载并预检，
确认安装后仅切换协调器，Core 和 LuCI 版本保持不变。要恢复上一版，点击
**回退 spike-apply** 并确认，也可以运行 `/usr/libexec/spike-apply submit apply-rollback`，
再用 `/usr/libexec/spike-apply status` 查看结果。

**Core** 按设备架构选择 `x86_64-unknown-linux-musl` 或 `aarch64-unknown-linux-musl`。
预检执行候选版本、管理接口能力、配置和启动计划检查。确认安装后才停止正在运行的引擎，
执行独占监听端口的主机检查、替换并等待就绪。成功后保留一个旧版本，可通过 **回滚核心** 换回。

安装包和开发上传都会先激活协调器。持有生命周期锁且确认没有未完成的恢复时，
协调器将旧版的回退文件迁移到 `/etc/spike/control/core/spike.rollback`。
已有回退文件会保留，后续迁移脚本不会覆盖它或移动 Core 恢复日志。
如果安装中断后只更新了启动脚本，开机和手动启动仍会检查旧版
`/var/lib/spike/control/` 下的 Core、配置和 Profile 恢复日志，以及
`/etc/spike/core/recovery`。遇到遗留日志时会停止启动并记录路径。
请保留日志，在原版本下完成对应的恢复，再重试升级。不要手动删除或搬移日志。

替换前会在 `/etc/spike/control/core/recovery` 保存一个受限权限的恢复日志，
包括原 binary 和原运行状态。自动回滚失败时保留该日志，不随操作历史清理；
存在待恢复日志时拒绝新的安装，更新页面提供 **Recover Core** 入口重试。
首次安装失败可以恢复到未安装、未运行状态；已提交但未清理的日志仅做清理，
不会撤销已完成的安装。恢复失败会显式报错并保留副本，不声称已恢复。
安装完成与恢复完成使用不同的终态标记，并校验标记格式与所属操作；损坏或
不匹配的恢复日志会明确报错，不会据此跳过回滚或修改服务。恢复操作删除日志
前，也会保存仍在历史中的原安装任务结果，避免其终态证据随日志清理而丢失。
只有操作结果成功写入后才清理日志，
状态写入失败后的重试不重复已经完成的二进制替换。可捕获的终止信号会退出
worker，由退出处理收尾，而不是清理后继续原操作。已有恢复日志的 Core 恢复
不依赖先读出配置快照；如果还需要启动服务，其配置与 readiness 检查仍必须通过。
Core 仓库的 `cargo test -p spike-apply` 在临时目录启动 Rust worker，
覆盖文件与服务边界故障、恢复重试、历史清理、终态写入失败，以及提交前后
收到 TERM/INT/HUP 的退出流程。还需要在设备上验收 procd、readiness 和掉电持久性。
状态与历史查询共用只读对账：worker 已退出时，不继续返回陈旧的 `running`。
对应 operation ID 的 Core 终态标记可以确认安装或恢复结果；没有充分终态证据
则返回 `interrupted` / `failed`，明确结果未确认。查询不重放变更、不删除恢复
副本，也不改写历史。Core 仓库的 `cargo test -p spike-apply` 覆盖 SIGKILL、
存活进程的操作归属、终态关联及查询与完成写入的交错。

三个组件共用下载路径。新安装默认 `auto`，优先使用正在运行的 Spike 已应用的 Mixed 代理，
传输中断或代理不可用时直连。证书、HTTP 拒绝和校验错误不会触发重试。
已有的显式 `direct` 仍会直连 GitHub，`spike` 仅走代理，`ghfast` 只加速公共归档。
私有仓库可配置 GitHub token，此时禁止第三方镜像。令牌存入 UCI，通过标准输入传给 curl，
不进入命令行、更新状态或操作日志。

界面只消费 Spike CLI / Control API 的结构化结果，不在前端复制路由或 DNS 语义。

## 设备路径

```text
/usr/bin/spike
/etc/config/spike
/etc/spike/profiles/*.conf
/etc/spike/profiles/.spike-effective
/etc/init.d/spike
/usr/libexec/spike-ctl
/usr/libexec/spike-api
/usr/libexec/spike-apply*
/usr/libexec/spike-gateway-guard
/usr/libexec/spike-runtime-context
/usr/libexec/spike-state-migrate
/etc/spike/control
/etc/spike/cache
/var/lib/spike
/run/spike/control.sock
/var/log/spike/spike.log
```

手动控制：

```sh
/etc/init.d/spike start
/usr/libexec/spike-ctl status --socket --json
# 事务化生成、校验并应用配置
/etc/init.d/spike reload_profile
# 仅重启上一次已应用的运行快照
/usr/libexec/spike-apply submit restart
```

已应用启动通过独立文件描述符读取保存的 UCI，避免同名 package 的待应用
delta 和 override 配置混入；显式应用新配置时仍读取 desired UCI。
`python3 scripts/test_startup_uci.py` 使用真实 UCI CLI 检查这条读取边界；
可通过 `SPIKE_TEST_UCI` 指定本地编译的 UCI，未安装时明确跳过。
这项测试不启动 procd，也不替代网关转发验收。

## 安全

- 不要把真实节点、订阅 URL、密码写进 git。
- UCI `proxy_auth` 和订阅 URL 在设备上是敏感配置。
- LuCI 已按管理员会话鉴权；rpcd 只把 Control API 暴露给 `luci-app-spike` ACL。

`luci-app-spike` 的 **read** 权限只开放明确列出的观察方法，例如状态、组、
连接、任务进度和日志。服务控制、配置应用、测速、主动诊断和脚本执行等
写操作需要 **write** 权限。rpcd 不再暴露通用 `api` 转发方法，所有 Control API
调用均通过固定的白名单 RPC 方法分类授权，防止新增 Core 路径意外扩大权限。

原始 UCI、Profile、订阅 diff 与服务命令行可能含可复用凭据，同样要求 write。
概览页使用只返回 `enabled`、`profile`、`capture` 的 `settings_summary`；
配置编辑页面需要管理员权限。[rpcd 的 write 角色继承对应 read 方法](https://github.com/openwrt/rpcd/blob/master/session.c)，
现有管理员功能保持可用。ACL 是叠加授权：部署者还需检查账户是否从其他
ACL 获得了通配权限、文件读取或 UCI 访问，单个 ACL 无法撤销别处授予的权限。

本地检查 `node scripts/test_acl.mjs` 核对完整 RPC 分类及概览读取路径。
在**明确授权的 OpenWrt 测试主机**上，以 root 运行
`sh scripts/test-rpcd-acl.sh`，才能验证真实 rpcd/uhttpd 的会话授权。若目标的
`/tmp` 以 `nodev` 挂载，可用 `RPC_TEST_TMPDIR=/root sh scripts/test-rpcd-acl.sh`
在允许设备节点的文件系统中创建测试专用 chroot；脚本退出时会删除该目录。
该测试使用临时 chroot、独立 ubus socket、合成配置与假控制命令，不改生产 ACL，
也不调用 init 服务；HTTP 仅监听 loopback，默认端口 `38187` 可用 `RPC_TEST_PORT`
覆盖，冲突时退出。退出时清理本次启动的进程和临时目录。
`RPC_TEST_ACL` 可指定旧 ACL 做负对照；实际 RPC 实现与期望权限仍来自当前源码。

rpcd 插件通过 `ucode-mod-socket` 在进程内直接访问 `/run/spike/control.sock`，
每次调用不再启动 `sh` 和 `curl`；连接参数和校验规则与 `spike-runtime-context`
一致，错误沿用 curl 的退出码。缺少该模块时退回 `spike-api`，并在 syslog
写一条 `luci.spike` 警告，`core_status` 的 `control_transport` 显示
`curl-fallback`。`python3 scripts/test_control_transport.py` 在设置
`SPIKE_TEST_UCODE`（ucode 解释器）和 `SPIKE_TEST_UCODE_LIB`（含 `fs.so`、
`socket.so` 的目录）后，用本地 Unix socket 服务逐项对比进程内客户端与
`spike-api`/curl 的结果；未设置时只运行源码检查。

`node scripts/test_control_schema_contract.mjs` 用 spike-core 的
`control-types.schema.json`（`SPIKE_CORE_DIR` 或同级 `spike-core` 目录）
校验 rpcd 处理函数发出的请求体，以及页面读取的响应字段、类型和状态枚举；
schema 不兼容变更时列出具体字段。找不到 schema 时跳过，设置
`SPIKE_REQUIRE_CONTROL_SCHEMA=1` 则直接失败。

## 翻译校验

开发检查需要 Python 3 和 GNU gettext（`xgettext`、`msgmerge`、`msgfmt`）。
修改 LuCI 文案后，运行 `python3 scripts/i18n.py --update`，补齐
`luci-app-spike/po/zh_Hans/spike.po`，再运行 `python3 scripts/i18n.py`。
检查会核对源码和菜单词条、中文覆盖及格式占位符；不翻译运行日志或配置原文。
动态状态按协议值本地化，原始诊断响应仍保留在“技术详情”，导出不变。
易与其它 LuCI 应用冲突的短词使用 `spike` 翻译上下文。
`upload.sh` 会在连接设备前用 `po2lmo` 编译并上传中文语言包；开发机需安装该工具，
或通过 `PO2LMO=/path/to/po2lmo` 指定 SDK 中的编译器，编译失败时不上传文件。

## 许可

- `spike` 包装脚本：MIT
- `luci-app-spike`：GPL-2.0-only（LuCI 惯例）
