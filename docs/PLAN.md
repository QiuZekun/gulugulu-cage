# Gulugulu Cage 第一版（v1.0）敏捷开发计划

本计划严格对应 [docs/PRD.md](./PRD.md)（v1.3 **「Electron 原生渲染工作台（`WebContentsView`）+ Swift 超轻无头 Linux 微内核底座（`Virtualization.framework` + 多 `netns` 容器）」**双核混合架构），摒弃传统「先画完所有外壳最后调底座」的瀑布流，采用**「先做核心技术拆雷（Spike PoC）→ 实测复盘定稿混合架构 → 再按每做完一刀自己当天就能真正在用（Dogfooding）的垂直里程碑」**推进迭代。

> [!IMPORTANT]
> **研发协作与发版质量门禁（Release Quality Gate — 全版本强制执行）**
>
> 为彻底避免 AI 开发自测盲区与隐性缺陷（屎山）跨版本累积，自 **v1.2 起** 每个大版本发布前严格执行 **「1 道主闸门 + 1 道轻量复核」**：
> 1. **主闸门（Feature Freeze 后、UI 收官/打包前 · 强制）**：引入一个**全新上下文、严格只读不改码的独立红队审核 Agent**（条件允许优先异构模型），按照 [docs/RELEASE_AUDIT_CHECKLIST.md](./RELEASE_AUDIT_CHECKLIST.md) 聚焦审查 5 大高危维度（数据寿命与跨重启持久化、误删与非 UTF-8 编码保护、升级/回滚/取消一致性、跨模块连续组合操作、自动化测试假阳性盲区与发布脚本），输出带证据分级与离线复现脚本的审查报告；所有 **P0/P1** 问题必须建专步修复，并将复现断言**反转写入自动化回归套件**后方可放行。
> 2. **轻量复核（正式 `package-dmg` / 打 Tag 发版前 · 5 分钟）**：仅复审「审计修复 PR + UI 重绘 Diff + `release.yml`」，确认未误删安全确认框、未破坏 IPC 契约且打包校验路径无回归。

---

## 阶段零：核心技术拆雷探路（Spike / PoC —— 优先消灭最大不确定性）

> **阶段目标**：不写任何复杂业务 UI，用最简原型验证全项目最关键的 3 个硬指标：**「单底座空载内存真的只有 ~200MB 吗？」**、**「双 Namespace 绑不同代理真的 100% 零泄漏且互不干扰吗？」**、**「`VZVirtualMachineView` 跑 Chromium 刷 Gemini 网页版手感真的丝滑吗？」**
>
> **技术落地设计文档**：详见 [docs/SPIKE.md](./SPIKE.md)（含本机免 Xcode 构建签名流水线、Debian 6.12 `arm64` 极简底座裁剪、双 `netns` + 内置双 Mock / 真实代理验证架构及 `< 100ms` Wayland 瞬切方案）。

- [x] **Step 0.1：初始化 Swift 6 + SwiftUI 最小宿主工程与虚拟化签名**
  - 建立 macOS 14.0+ (`arm64`) 工程，配好 `com.apple.security.virtualization` Entitlements 与 `Makefile` 本地一键自签名构建脚本。
  - **验收标准**：成功拉起一个不带默认 NAT 网卡的最小 `linux_arm64` 测试内核，开启 `VZVirtioTraditionalMemoryBalloonDeviceConfiguration`，确认宿主机空载新增内存稳定在 ~200MB 左右。

- [x] **Step 0.2：验证「单底座内双 `netns` 独立代理 + 物理级 Kill Switch」PoC**
  - 在该测试底座内创建 `netns-a`（绑定代理 A）与 `netns-b`（绑定代理 B），流量经 `tun` + `vsock` 转发至宿主机用户态代理通道，Root Namespace 保持零公网路由。
  - **验收标准**：`netns-a` 与 `netns-b` 同时请求 `ifconfig.me` 与 DNS 检测接口，分别精准显示各自代理的国家 IP 与远端 DNS；拔掉代理 A 后，`netns-a` 瞬间 100% 断网，绝不回退宿主机英国宽带 IP，且丝毫不影响 `netns-b` 正常上网。

- [x] **Step 0.3：验证「`VZVirtualMachineView` 高清 Chromium + 多工作区 0.1s 瞬切」PoC**
  - 在底座内跑起极简无边框 Wayland 合成器，分别在 `netns-a` 和 `netns-b`（外加各自独立的 `mntns` 挂载不同 `/etc/localtime` 时区）里各拉起一个 Chromium 打开 `gemini.google.com` 与 `browserleaks.com`。
  - **验收标准**：SwiftUI 窗口拖拽缩放时 Chromium 自动适配 Retina 高清分辨率、60fps 滚动顺畅；通过 `vsock` 发指令在两个工作区之间切换耗时 < 100ms，且两边浏览器检测到的时区、IP、WebRTC、Geolocation 封禁状态 100% 符合预期。

> [!IMPORTANT]
> **架构演进注记（v1.2 → v1.3 实测复盘决策）**
>
> 在完成阶段零（Step 0.1–0.3）及首版带 GUI 引擎镜像真机实测后，我们验证并确认了两项关键工程事实：
> 1. **微内核底座与网络隔离大获成功**：单共享 Linux 微内核底座 + 多 `netns` 硬隔离 + 物理级 Kill Switch（Step 0.1–0.2）实测冷启动 **< 0.7s**、宿主机空载常驻 **~200MB**、Zero-NAT 双 `netns` **100% 零串流零泄漏**。
> 2. **VM 内渲染浏览器存在体验天花板**：将 Chromium 放在 Linux VM 内走 2D Virtio-GPU 软渲染 + Linux `fcitx5`，在 Retina 2x 与远程桌面场景下滚动帧率不如 macOS 原生丝滑，且 `fcitx5` 词库与打字手感明显逊于 macOS 原生输入法（对比 `Claude-Cage` 采用宿主机 Electron 原生 `WebContentsView` 带来的 **120fps Metal 硬件加速**与 **Mac 原生拼音体验**）。
>
> **定稿决策**：自里程碑一起正式升级为 **v1.3 双核混合架构**——将浏览器层上移至 macOS 宿主机 **Electron 原生 `WebContentsView`**（每笼独立 `persist:cage-<id>` 分区 + `session.setProxy()` 强绑宿主机 `CageProxyMultiplexer` + CDP 锁死时区/语言与禁定位，与笼内 CLI 100% 共用同一代理出口与物理 Kill Switch）；同时将 Linux 微内核底座彻底砍掉 Sway / Chromium / fcitx5 / 字体等图形栈，瘦身为 **~80–120MB 纯无头 CLI & 代码隔离引擎**（由 Swift `gulugulu-engine-host` 守护进程托管，空载常驻 ~200MB）。既对齐一等公民 120fps 原生手感，又继续保持相比 `Claude-Cage`（单账号 4GB Lima VM）多开内存节省 **70%+** 的核心护城河。

---

## 里程碑一（v0.1）：「120fps 原生丝滑锁区刷 Gemini 网页版」最小养号可用版

> **交付价值**：做完这一阶段，**你当天就可以在 120fps Metal 硬件加速 + Mac 原生输入法的丝滑体验下，把真实的印度/美国 Google 账号安全登进去日常刷 `gemini.google.com` 稳定养号了**，多开内存比 `Claude-Cage` 省 70%+！

- [x] **Step 1.1：将 `gulugulu-engine` 瘦身为纯无头 CLI 底座镜像并修复 `Makefile` 镜像缓存校验**
  - 重构 `guest-image/engine/` 构建流水线：彻底移除 `sway`、`seatd`、`chromium`、`fcitx5`、`fonts-noto-cjk`、`cage-wl-secctx` 等全部图形与输入法包，仅保留 Linux 6.12 `arm64-16k` 内核、无 `systemd` 极简 PID 1、`gulugulu-engined`、`hev-socks5-tunnel`、`nftables` 与核心系统工具。
  - 修复 `Makefile` 与校验脚本中的引擎镜像缓存判定逻辑：改为基于 `manifest.json`（校验源码摘要与产物 `SHA-256` 完整性）判断缓存有效性，而非依赖容易因 `git checkout` 失真的文件 `mtime`（`-nt` / Make 时间戳比较）触发不必要重编。
  - **验收标准**：`gulugulu-engine-arm64.tar.zst` 体积从 ~402MB 暴瘦至 **~80–120MB**；无头微内核冷启动至 `vsock` RPC 就绪耗时 **< 1.5s**，宿主机空载 `phys_footprint` 稳定在 **~200MB**；重复执行 `make verify-1.1` 在 `manifest.json` 校验通过时秒级命中缓存不重编。

- [x] **Step 1.2：实现宿主机统一代理网关（`CageProxyMultiplexer` 双端同源）与 Swift 引擎守护进程 Unix Socket RPC 服务**
  - 升级 Swift `GuluguluCore` 并封装常驻守护进程 `gulugulu-engine-host`：在宿主机通过本地 Unix Domain Socket 提供 JSON-RPC 控制服务（底座生命周期、内存气球状态、笼子网络网关编排）。
  - 扩展 `CageProxyMultiplexer` 为 **Web + CLI 双端统一零泄漏网关**：为每个激活笼子同时暴露**宿主机 `127.0.0.1:<port>` 本地代理网关端口**（供 Electron `WebContentsView` 绑定）与**专属 `vsock` 代理端口**（供 Linux `netns` 内 `hev-socks5-tunnel` 接入），100% 共享同一上游代理隧道、远端 TCP DNS 与物理级 Kill Switch（无任何直连回退分支）。
  - **验收标准**：同一笼子的宿主机本地代理端口与 Linux `netns` 并发请求均 100% 命中同一上游出口 IP 与远端 DNS；触发该笼 Kill Switch 或断开上游代理后，本地代理端口与 `netns` 双端在 < 100ms 内同步 100% 物理断网，0 直连漏包，且不影响其他笼子。

- [x] **Step 1.3：搭建 Electron + `WebContentsView` 120fps 锁区浏览器内核**
  - 初始化 Electron（Apple Silicon `arm64`，React + TypeScript）主进程与原生 `WebContentsView` 多实例/多标签页管理器，每个账号笼子绑定独立持久化分区 `session.fromPartition('persist:cage-<id>')`。
  - 落实全套「防 Google 归属地漂移」会话锁（先锁后开 Gate-before-Navigate）：
    - `session.setProxy()` 强制绑死 Step 1.2 分配的本笼本地代理网关端口（无 `DIRECT` 回退）；
    - Chromium 启动与会话策略禁用 QUIC（`--disable-quic`）、关闭内置 DoH、锁定 WebRTC `disable_non_proxied_udp`；
    - 通过 CDP 注入 `Emulation.setTimezoneOverride`（锁定目标国 IANA 时区如 `Asia/Kolkata`）、`Emulation.setLocaleOverride` + 请求头 `Accept-Language`（如 `en-IN,en`），并隐藏自动化特征；
    - `setPermissionRequestHandler` / `setPermissionCheckHandler` 全局永久拒绝 `geolocation`；
    - 支持同笼多标签页新建/关闭/切换、`Cmd+C/V/X/A/T/W/R/L` 原生快捷键与预置 4 个养号书签（`Gemini`、`Google AI Studio`、`查账号归属地 policies.google.com/terms`、`IP/DNS 泄漏自检`）。
  - **验收标准**：同时打开印度与美区两个笼子的 `WebContentsView` 访问 `browserleaks.com` 与 `gemini.google.com`，实测 120fps 滚动丝滑、macOS 原生中文输入法候选框零延迟，且两边的 Cookie、出口 IP、远端 DNS、JS 时区/语言、WebRTC 与 Geolocation `PERMISSION_DENIED` 100% 隔离达标。

- [x] **Step 1.4：实现 `CageProfile` 持久化、Keychain 代理账密管理、国家预设模板与「启动前锁区一致性熔断器」**
  - 实现账号笼子配置模型 `CageProfile` 的本地持久化增删改查，敏感代理账密通过 macOS Keychain 安全读写；内置高频养号国家预设模板（🇮🇳 印度、🇺🇸 美国、🇯🇵 日本、🇸🇬 新加坡、🇹🇷 土耳其、🇹🇼 台湾等，自动填充标准 IANA 时区与 Locale）。
  - 实现 **Pre-flight Region Guard（启动前锁区一致性熔断器）**：激活任何笼子前，先经由该笼绑定代理实测出口 IP 归属国、延迟与 ASN 类型；**若实测出口国与目标锁区国不一致（或代理不可达），立即红灯熔断拦截**，严禁挂载或导航该笼的 `WebContentsView` 与 CLI 网络。
  - **验收标准**：给「🇮🇳 印度笼子」故意填入英国或美国代理，点击启动 100% 触发红色熔断拦截界面，抓包确认目标网页 0 请求发出；代理密码在磁盘配置文件中 0 明文落盘。

- [x] **Step 1.5：完成 v0.1 高颜值一体化原生窗口（极简侧边栏 + 锁区 HUD + 120fps 多标签浏览器 + 实时状态栏）**
  - 参考现代化极简桌面工作台视觉规范，打磨高颜值 React + TypeScript 主界面：
    - 左侧多账号笼子切换侧边栏（国旗徽章、名称、在线/冷冻状态、0.1s 瞬切、新建与编辑代理配置弹窗）；
    - 顶部锁区安全态势栏（Region Lock HUD：目标国绿盾、一键打码出口 IP、IANA 时区、Kill Switch 状态与内存占用）；
    - 主区多标签 120fps `WebContentsView` 浏览器视口（含地址栏、预置养号书签栏）与底部实时状态栏（实时代理延迟 ms、出口 IP 归属、目标国实时时钟）。
  - **验收标准**：v0.1 完整闭环可用！实测同时开启 3～4 个不同国家 Google 账号流畅刷 `gemini.google.com`，切换账号 < 0.1 秒，Mac 原生输入法体验完美，总内存稳定在 **2.5GB 以内**。

---

## 里程碑二（v0.2）：「打通无头底座 `agy` CLI + VirtioFS 隔离挂载 + 同笼 OAuth」双核闭环版

> **交付价值**：把 **Google Antigravity CLI (`agy`)** 关进无头微内核的同源五重 Namespace 笼子里，通过 `xterm.js` 与宿主机 `WebContentsView` 无缝联动，实现**「一次网页登录，终端一键回跳同笼浏览器授权，直接安全改 Mac 本地代码」**！

- [x] **Step 2.1：无头引擎镜像集成 `agy` CLI 与核心开发工具链**
  - 在无头 `gulugulu-engine` 镜像只读共享层预装官方 `linux_arm64` 版 **Antigravity CLI (`agy`)**、Node.js LTS、Python 3、Git、ripgrep（所有账号共享同一份二进制物理内存页，每个笼子的 `~/.gemini/antigravity-cli` 配置与凭证独立落盘于各自 `/data/cages/<id>/home`）。
  - **验收标准**：笼内执行 `agy --version` 秒级响应，镜像压缩体积仍严格保持在轻量区间，笼子 A 与笼子 B 的 `agy` 凭证目录完全隔离。

- [x] **Step 2.2：完善 `gulugulu-engined` 动态五重 Namespace 笼子编排与 `cgroup.freeze` 冷冻管理**
  - 由 `gulugulu-engined` 接收 `gulugulu-engine-host` 下发的 `vsock` 指令，按 `cage_id` 动态创建五重硬隔离容器（`netns` + `mntns` + `utsns` + `pidns` + `ipcns`）并纳入独立 `cgroup v2`：
    - 绑定该笼专属 `tun0` + `hev-socks5-tunnel` 接入宿主机 `CageProxyMultiplexer` 同一上游网关，拥有独立 `127.0.0.1` 回环；
    - 独立持久化 `/data/cages/<id>/home`、独立 bind-mount `/etc/localtime`（与前端 CDP 时区严格一致）、独立随机持久化 `/etc/machine-id` 与对应 `LANG`；
    - 支持一键 `cgroup.freeze` 冷冻/解冻后台闲置笼子（联动 Electron 侧休眠后台 `WebContentsView`）。
  - **验收标准**：同时拉起印度与美区两个笼子，验证彼此完全看不见对方的进程、文件与 `127.0.0.1` 端口；执行冷冻后该笼容器 CPU 立即归零。

- [x] **Step 2.3：实现按笼精确隔离的 VirtioFS 本地项目挂载**
  - 将用户为指定笼子显式授权的宿主机本地代码目录通过 VirtioFS 传入无头微内核底座，再由 `gulugulu-engined` **仅 bind-mount 到该笼 `mntns` 的 `/workspace/<project>` 下**。
  - **验收标准**：笼子 A 只能读写授权给 A 的项目目录，既看不见宿主机 `~` / `~/.ssh`，也看不见授权给笼子 B 的项目目录。

- [x] **Step 2.4：打通 Unix Socket + `vsock` 多会话 PTY 流与 `xterm.js` 终端面板集成**
  - 在 `gulugulu-engined` 中实现 `setns` 进入指定笼子五重 Namespace 开启伪终端（PTY），经 `vsock` 与 `gulugulu-engine-host` Unix Domain Socket 桥接至 Electron 前端 **`xterm.js`**（支持多 Tab、WebGL 加速渲染、`SIGWINCH` 窗口大小实时同步与 `[✦ 启动 agy]` 快捷按钮）。
  - **验收标准**：在分屏终端面板运行 `agy` TUI 流畅无闪烁；终端内执行 `date` 与 `curl ifconfig.me` 输出的时区和出口 IP 与右侧同笼 `WebContentsView` 100% 一致。

- [x] **Step 2.5：打通同笼 OAuth 自动回跳至 `WebContentsView` 闭环**
  - 在笼内注入自定义 `/usr/local/bin/xdg-open` 与 `$BROWSER` 转发器：当 `agy` CLI 发起 Google OAuth 登录 URL 时，经 `vsock` + Unix Socket 通知 Electron 在**同一个笼子的 `WebContentsView` 中自动弹出新标签页**，复用已登录的该国 Google 账号完成授权，并将 localhost OAuth 回调安全桥接回该笼 `netns` 的 `127.0.0.1` 监听端口。
  - **验收标准**：在已登录印度 Google 号的笼子 `xterm.js` 终端首次执行 `agy` 登录，右侧同笼 `WebContentsView` 自动弹出授权标签页，点击确认即刻完成 CLI 认证，全程零跨区泄漏。

---

## 里程碑三（v0.3）：「All-in-One 一体化工作台」体验完全体

> **交付价值**：补齐三态工作区秒切、实时项目文件树与内置 `Monaco Editor` 代码编辑器，无需切出外部 IDE，完整对齐并超越 `Claude-Cage` 的一体化 AI 开发体验。

- [x] **Step 3.1：实现顶部三态工作区布局秒切与分栏记忆**
  - 支持快捷键与顶栏按钮一键秒切 **`[🌐 Gemini 网页全屏]`**（隐藏代码区，120fps 沉浸刷网页）、**`[⚡️ 网页 + agy 分屏]`**（左文件树 + 中上编辑器 / 中下终端 + 右 `WebContentsView` 并排，拖拽分割条实时同步原生视图边界）、**`[💻 纯代码开发]`**（隐藏右侧 `WebContentsView` 并可选挂起后台渲染省内存）。
  - **验收标准**：三种姿态切换顺滑无闪烁，`WebContentsView` 视口坐标与缩放跟随拖拽零错位，分栏比例自动持久化记忆。

- [x] **Step 3.2：开发实时项目文件树面板（主进程监听宿主机授权目录）**
  - 展示当前笼子授权挂载目录的文件树，支持展开/折叠、新建文件或文件夹、重命名、删除、在 Finder 中显示；由 Electron 主进程监听宿主机授权目录文件变更事件（`FSEvents`），当笼内 `agy` 生成或修改代码时前端实时无感刷新。
  - **验收标准**：`xterm.js` 终端里 `agy` 批量新建或删除 5 个代码文件，左侧文件树在 300ms 内自动同步更新。

- [x] **Step 3.3：集成内置 `Monaco Editor` 代码编辑器**
  - 在工作台中集成 VS Code 同源的 **`Monaco Editor`**，直接在宿主机侧零延迟读写授权挂载目录：支持多文件 Tab、主流语言语法高亮、行号、页内搜索替换、`Cmd+S` 保存，以及文件被笼内 `agy` 修改后的自动热重载与未保存冲突提示。
  - **验收标准**：打开千行代码文件滚动与编辑丝滑流畅，与下方 `xterm.js` 中的 `agy` 协同改码无读写冲突。

---

## 里程碑四（v1.0）：零门槛新手引导、异常韧性、全量视觉精修与开源发布打包

> **交付价值**：让任何下载 `.dmg` 的纯小白开源用户**零 Docker、零 Xcode、零命令行**即可一键部署 ~230MB 预装 `agy`+Node+Python+Git 的轻量引擎包开箱即用，抗住中途断网与 Mac 合盖异地唤醒等极端边缘风控场景，并在全量前端 UI/UX 精修后正式签名公证发布 `v1.0.0`。

- [x] **Step 4.1：实现小白零门槛 Onboarding 引擎下载向导与「养号防改区提示卡」**
  - 面向无任何开发/虚拟机背景的新手：双击打开 `.app` 自动复用 macOS 系统自带 `Virtualization.framework` 与内嵌 `gulugulu-engine-host`（零 Docker / 零外部依赖）；自动校验硬件与系统基线（Apple Silicon `arm64` + macOS 14+）。
  - 首次启动检测到本地未部署无头引擎镜像（`vmlinuz` / `initrd.img` / `rootfs.ext4` + `manifest.json` 校验不通过）时，自动进入引导向导：支持一键带实时进度条、速度显示与断点续传（HTTP `Range`）拉取预装 `agy`+开发工具链的 `gulugulu-engine-arm64.tar.zst`（实测 **~230MB**，支持自定义镜像源 URL 与离线 `.tar.zst` / 目录手动导入），严格校验 `manifest.json` 与 `SHA-256` 后原子解压落盘。
  - 引擎就绪后顺滑衔接「创建你的第一个锁区笼子」引导流，并展示简明易懂的 **「Google 账号防改区三原则」提示卡**（不混登未隔离手机 App、不频繁跨国切换代理、推荐静态住宅/ISP 节点）。
  - **验收标准**：清空本地 `Application Support` 目录模拟全新小白用户，从首次启动、自动下载/校验解压引擎包到拉起首个锁区笼子全流程零命令行、零报错、断点续传与损坏包 `SHA-256` 拦截全部通过。

- [x] **Step 4.2：完善运行期代理掉线热重连与 Mac 休眠唤醒（Sleep/Wake）防漏保护**
  - 后台巡检活跃笼子的上游代理连通性与延迟：一旦节点掉线，顶部 HUD 与状态栏立即变红告警（底层 `CageProxyMultiplexer` 已物理断流零漏包），支持更换或恢复节点后免重启一键热重连（Web + CLI 双端同步恢复）。
  - 监听 macOS 系统休眠与唤醒事件（Electron `powerMonitor` + `gulugulu-engine-host` `NSWorkspace` 通知）：确保 MacBook 合盖休眠再异地开盖唤醒时，先挂起笼子网络请求、同步校准无头 VM 时钟并重新通过 Pre-flight 出口国家校验后，再放行 `WebContentsView` 与笼内 `netns` 流量。
  - **验收标准**：模拟运行中途掐断代理、Mac 休眠唤醒与网络切换，全过程抓包验证 `WebContentsView` 与 `agy` CLI 均 **0 宿主机真实 IP 数据包泄漏**。

- [x] **Step 4.3：全应用前端 UI / UX 统一视觉精修、链式代理与交互打磨**
  - 在 Onboarding、三态工作台、实时文件树、内置可开关 `Monaco Editor`、`xterm.js` 与断网/唤醒告警态全部就位后，集中完成全量 Apple 原生极简视觉精修与核心交互升级：
    - 收敛精简顶部导航栏与底部通栏：合并为 `45px` 单行可拖拽一体化顶栏（去冗余 IP、支持 `1080×680` 窄窗 0 重叠）与 `100%` 贯穿全宽一体化底栏（左侧只读引擎状态 + 隧道/IP/延迟 + 右侧永不截断时钟与总内存），全局设置纯净化（3 态跟随系统主题、按模式上下文切换分屏/纯代码上下或左右布局偏好、自定义书签管理、引擎详情与三原则）；
    - 新增可视化「🛡️ 六维锁区启动自检动画（Pre-flight Security Visualizer）」：冷激活、唤醒复检与手动重检时 0 闪绿逐项点亮六维护盾、全绿后带 2 秒倒计时停留（可点击立即进入），已在线笼子瞬切 `< 50ms` 零打断；
    - 重构新建/编辑笼子为「节点优先 → 一键检测自动匹配国家、精确城市 IANA 时区与 Locale + 自定义任意地区」，并在 Swift `CageProxyMultiplexer` / `PreflightRegionGuard` 与 Keychain 完整打通 Web + CLI + TCP-DNS 非阻塞 **2 跳链式代理（中转 → 住宅出口）**。
  - **验收标准**：深/浅双主题多分辨率实机审图零瑕疵，`verify-4.3`、`verify-4.3-chain` 及全量历史回归 100% PASS。

- [x] **Step 4.3b：按笼持久化确定性浏览器硬件指纹隔离（Canvas 2D / WebGL / AudioContext）**
  - 为每个 `CageProfile` 生成并持久化唯一 `fingerprintSeed`（支持开关与手动重置），在主世界 Preload（覆盖主帧与 `iframe` 子帧）中对 **Canvas 2D（`toDataURL` / `toBlob` / `getImageData`）**、**WebGL / WebGL2（`readPixels`）** 与 **AudioContext（`AudioBuffer.getChannelData` / `OfflineAudioContext`）** 施加肉眼/人耳不可感知的确定性微扰（不伪造假显卡名、不碰 `Function.prototype.toString`、零常驻 CDP），确保同一笼子跨刷新跨重启指纹 100% 恒定、不同笼子之间 100% 互异。
  - **验收标准**：同时开启 3 个不同国家笼子在同类指纹检测脚本与 `ip.net.coffee/claude/` 中验证 Canvas / WebGL / Audio 哈希两两互异、同笼跨重启恒定，且 `verify-1.3` / `verify-2.5`（Google 登录与 OAuth v3）/ `verify-4.3` 全部零回归通过。

- [x] **Step 4.4：全链路红蓝对抗验收、高颜值开源文档与 `.dmg` 签名公证打包**
  - 在非目标国真实宿主机环境（如 `Europe/London` + `en-GB`）下对 4 国并发笼子进行完整防泄漏、跨笼隔离与内存压测（确认 4 笼全功能并发总内存 **≤ 2.8GB**）。
  - 编写完整开源版 `README.md`（精修后的高颜值产品实机截图、v1.3 双核混合架构图、Google 锁区防漂移指南、本地源码构建与引擎包发布说明），打通 Electron `.app` 与内嵌 `gulugulu-engine-host`（含 `com.apple.security.virtualization` Entitlements）的联合 Developer ID 签名、Apple 公证（Notarization）与 `.dmg` 自动化打包流水线，发布 `v1.0.0` Release（附 `gulugulu-engine-arm64.tar.zst` 与 `manifest.json` 资产）。
  - **验收标准**：在一台干净的 Apple Silicon Mac（macOS 14+）上双击安装 `.dmg` 后，无需安装任何开发工具即可开箱完成多国 Google 账号 120fps 锁区养号与 `agy` CLI 隔离开发全流程。

- [x] **Step 4.5：内置「应用 + 无头引擎」双层一键检查更新、`SHA-256` 强校验、原位原子替换与自动重启（兼容 Ad-hoc 与 Developer ID）**
  - 新增主进程双层更新引擎 `desktop/src/main/appUpdateService.ts`：弃用在开源 Ad-hoc 自签名下直接报错的 `Squirrel.Mac`，默认对接 GitHub Releases `releases/latest`（同时支持 `GULUGULU_UPDATE_FEED_URL` 与设置面板自定义镜像源），分别对桌面应用 `Semver` 版本与 `<userData>/engine/manifest.json`（`imageVersion` + `archive.sha256`）做独立比对（仅更应用时绝不浪费流量重下 ~232 MiB 引擎；引擎更新时先优雅停机再复用 `EngineOnboardingService` 四重 `SHA-256` 原子替换并热重启 VM）。
  - 下载 `.dmg` 后强制拉取 `SHA256SUMS.txt` 流式校验摘要（不匹配立即销毁阻断），静默只读挂载 `.dmg` 核验 `CFBundleIdentifier === "com.gulugulu.cage"`、深层 `codesign` 及 `gulugulu-engine-host` `com.apple.security.virtualization` 权限，并在 `finally` 中确保干净卸载；独立打包态通过 `ditto` 同级暂存 + 独立脱离脚本轮询旧 PID 优雅退出后完成 `.backup` 原子 `mv` 切换（失败秒级回滚）与 `open -n` 自动拉起新版，开发态（`!app.isPackaged`）与只读卷提供安全兜底。
  - 右上角 `⚙️` 全局设置新增「软件更新」区块与菜单栏 `Gulugulu Cage → 检查更新…` 标准入口，后台静默发现新版时仅亮起极简翡翠绿提示圆点（零弹窗打扰）。
  - **验收标准**：`make verify-updater` 在隔离目录 `/tmp/gulu-updater-e2e/Gulugulu Cage.app` 完成真实独立 `.app` 从 `1.0.0` 到 `1.0.1` 在线校验、篡改 `.dmg` 100% 拦截、原位原子替换自动重启、引擎独立 `0.2.0 -> 0.2.1` 热升级及 `<userData>` / Keychain 100% 无损保留与 `0` 孤儿进程端到端闭环验收。

---

## 里程碑五（v1.1）：内置 `mihomo` 节点池、本机 Clash 客户端一键导入与「机场中转 × 住宅出口」混搭链式代理

> **交付价值**：在 100% 保留 Gulugulu Cage 轻量化单 VM、120fps 原生浏览器、按笼独立指纹、`<3.5ms` 双端物理 Kill Switch 与按笼 DNS 反查 `ATYP=0x03` 域名还原的基础上，通过随 `.dmg` 内嵌按需拉起的单实例受控 `mihomo` 协议核心，实现 **一键扫描复用本机 Clash Verge Rev / ClashX / Clash Party / FlClash / Surge 订阅节点**，原生通吃 VLESS / VMess / Trojan / SS / Hysteria2 / TUIC，并支持 **「机场导入节点中转 → 自购静态住宅 ISP 出口」** 黄金养号链式组合与物理网卡绑定防宿主机 TUN 套娃。

- [x] **Step 5.1：内嵌受控单实例 `mihomo` 核心、本机代理客户端只读扫描器与订阅/分享链接节点池后端**
  - **可复现内嵌 `mihomo` 打包与合规**：新增 `scripts/fetch-mihomo.sh`（锁定官方 `mihomo` `darwin-arm64` 版本与硬编码 `SHA-256` 校验，支持缓存复用），接入 `Makefile`、`scripts/package-dmg.sh` 与 `.github/workflows/release.yml` 打入 `Contents/Resources/bin/mihomo`（含签名校验与 `THIRD_PARTY_LICENSES` GPL-3.0 独立子进程合规声明），开发态与打包态统一可寻址。
  - **本机代理客户端只读扫描器与多格式节点池（`proxyClientScanner.ts` + `proxyNodePoolService.ts`）**：
    - 只读扫描 macOS 已知客户端配置目录（Clash Verge Rev、ClashX / ClashX Meta、Clash Party / Mihomo Party、Clash Nyanpasu、FlClash、Clash Mi、Surge、ShadowsocksX-NG，以及识别 `age` / `FLEN` / `SakuraCat` / `Vortex` 私有加密配置并给出友好中文迁移提示），绝不启动原软件、不改原文件、不执行增强脚本；
    - 统一解析 Clash/Mihomo YAML、Surge `.conf`、订阅链接（通过 `electronNetClient.ts` `net.fetch` 支持系统代理与手动刷新）、Base64 节点列表与标准分享链接（`vless://`、`vmess://`、`trojan://`、`ss://`、`hysteria2://`/`hy2://`、`tuic://`、`socks5://`、`http://`）；严格过滤 `ca`/`certificate`/`private-key`/`interface-name`/`routing-mark` 等本地危险字段，拒绝把 `127.0.0.1` / `localhost` 回环地址作为上游节点，敏感节点配置以 `0600` 私有权限落盘、IPC 元数据与日志零明文泄漏。
  - **按需懒加载单实例受控 `mihomo` 引擎 + 物理网卡防 TUN 套娃（`managedMihomoService.ts`）**：
    - 全手动 SOCKS5/HTTP 笼子时 **0 进程启动（+0 MB）**；任一笼子选用导入节点或发起批量测速/草稿探测时懒加载唯一 1 个受控 `mihomo` 进程（`127.0.0.1:<随机端口>`、`tun.enable: false`、`allow-lan: false`、`find-process-mode: off`、`external-controller-unix`、`unified-delay: true`、`geo-auto-update: false`、高熵随机账密 + `IN-USER` 按笼分流 + 末尾强制 `MATCH,REJECT` 零直连）；
    - 自动识别并绑定宿主机活动物理网卡（如 `en0`，排除 `utun`/`lo0`/`awdl`/`llw`/`bridge`/`gif`/`stf` 等虚拟接口，支持手动指定覆盖），彻底绕过宿主机 Clash TUN 防套娃串区；
    - 无缝接入现有 `CageBrowserManager` 与 Swift `CageProxyMultiplexer`：支持单节点（导入节点）与全部 4 种 2 跳链式组合（`导入→导入`、`导入→手填住宅 ISP`、`手填→导入`、`手填→手填`），完整保留 Web + CLI 同源网关、`<3.5ms` Kill Switch、按笼 `ATYP=0x03` 域名还原与休眠唤醒保护；支持节点池并发延迟测速与 Keychain `-25308` 锁定错误中文友好翻译。
  - **验收标准**：`make verify-5.1` 自动化验证 `mihomo` `SHA-256` 校验与按需懒加载生命周期、多客户端只读扫描与危险字段/加密文件/回环拦截、分享链接与订阅解析、`IN-USER` 双笼独立节点隔离 + `MATCH,REJECT` 零直连、物理网卡筛选防 `utun`、以及「导入节点中转 → 本地模拟住宅 SOCKS5 出口」2 跳链式端到端连通 + Kill Switch `<100ms` 断流，历史 `verify-4.3-chain` / `verify-updater` 全部零回归通过。

- [x] **Step 5.2：前端「订阅/客户端一键导入 + 节点池管理」UI、混搭链式代理交互与全链路实机打磨**
  - 遵循全局 `gemini-frontend-design` 视觉规范，在新建/编辑笼子「2. 上游代理配置」升级直观三态切换（`订阅导入` | `单节点` | `链式代理`）：
    - **订阅导入 / 节点池视图**：一键「自动检测本机代理软件」（列出 Clash Verge Rev / ClashX / Clash Party / FlClash / Surge 等及可导入节点数，一键「导入此配置」）、`+ 添加来源`（订阅链接可刷新 / 本地 YAML·Conf 文件 / 粘贴分享链接）、国家国旗分组胶囊筛选、搜索框、协议徽章（`VLESS` / `Trojan` / `SS` / `Hy2` 等）、一键批量测速与点选直用；
    - **单节点 & 链式代理无缝混搭**：单节点支持「从节点池选」或「手动填 SOCKS5/HTTP」；链式代理的中转跳（第 1 跳）与最终出口（第 2 跳）各自支持自由切换「节点池选择」与「手动填 SOCKS5/HTTP」，顶部链路预览实时可视化（如 `Cage → [🇭🇰 机场中转 (VLESS)] → [🇮🇳 静态住宅 ISP] → 目标网站`），一键检测自动匹配出口国、精确城市 IANA 时区与 Locale；
    - **全局设置新增「内置代理核心与防套娃出口网卡」卡片**：展示 `mihomo` 运行态（未按需启动 `0 MB` / 运行中及独立端口）与物理出口网卡选择器（默认「自动绕过宿主机 TUN (`en0`)」），并美化 macOS Keychain `-25308` 锁定时的中文解锁指引弹窗。
  - **验收标准**：深/浅双主题与 `1080×680` / `1440×900` 实机截图肉眼自审零瑕疵；`make verify-5.2` 覆盖前端扫描导入、节点搜索筛选、测速、单节点与「导入中转 × 手填出口」混搭链式保存激活端到端断言，并完成 `make package-dmg` 验证打包 `.app` 内嵌 `mihomo` 开箱即用。

---

## 里程碑六（v1.2）：多 AI CLI 一键启用与账号笼子 AES-256-GCM 加密备份 / iCloud Drive 跨 Mac 同步

> **交付价值**：一台 Gulugulu Cage 彻底通吃 **`agy` + Claude Code + Gemini CLI + Codex CLI** 四大主流 AI 编程助手（全走同笼锁区代理与同笼 OAuth 浏览器），同时打通 **Mac mini ↔ MacBook Pro 跨机端到端加密 iCloud Drive 同步与 `.gulucage` 离线备份迁移**，换机不用重新登录养号！

- [x] **Step 6.1：多 AI CLI（Claude Code / Gemini CLI / Codex CLI）按需一键启用、笼内隔离安装与终端快捷启动**
  - **零镜像膨胀按需启用架构**：保持基础无头引擎压缩包 ~232 MiB 不膨胀（`agy` 继续预装只读层）；新增统一 CLI 工具注册表（`agy`、`claude` `@anthropic-ai/claude-code`、`gemini` `@google/gemini-cli`、`codex` `@openai/codex`），在笼内自动配置独立用户级 npm 全局前缀（`$HOME/.gulugulu-cli`）与 `PATH`（`$HOME/.gulugulu-cli/bin:/usr/local/bin:/usr/bin:/bin`），确保每个笼子的 CLI 安装包与认证凭证（`~/.gemini`、`~/.claude`、`~/.claude.json`、`~/.codex`）100% 独立持久化于 `/data/cages/<id>/home` 且绝不污染其他笼子。
  - **强制走本笼锁区代理安装 + 同笼 OAuth 全兼容**：安装/升级命令在目标笼 5-NS 容器内部执行，100% 经由该笼 `tun0` → `CageProxyMultiplexer`（及 `mihomo`）出网（0 宿主机直连漏包）；核查并完善笼内 `$BROWSER` / `xdg-open` 与 `localhost` OAuth 回调桥，确保 Google (`accounts.google.com`)、Anthropic (`claude.ai`)、OpenAI (`auth.openai.com`) 的 OAuth 登录链接与 `127.0.0.1` 回调在同笼 `WebContentsView` 全链路闭环。
  - **终端面板多 CLI 快捷入口与状态管理**：在 `TerminalSplitPanel.tsx` 终端栏提供清爽的多 CLI 快捷新建菜单/按钮（`✦ agy` / `Claude Code` / `Gemini CLI` / `Codex CLI` / `bash`）与安装状态检测（未安装时点击一键在实时 PTY 中执行安装并自动启动，支持升级与卸载），同步扩展 `CagePtyManager` 与 `gulugulu-engined` 轻量 CLI 探测接口。
  - **验收标准**：`make verify-6.1` 在离线可控模拟 npm/包源下验证 4 类 CLI 工具注册表、按笼隔离安装路径与 `PATH` 生效、跨笼安装与凭证 0 串扰（笼 A 安装的 CLI 与凭证在笼 B 不可见）、非预装 CLI 一键触发安装流与 `OAuth` 多域（Google/Anthropic/OpenAI）同笼回调闭环，以及历史 `verify-2.4` / `verify-2.5` / `verify-5.2` 零回归。

- [x] **Step 6.2：账号笼子 `AES-256-GCM` 端到端加密备份、跨 Mac Cookie 无损重加密与 iCloud Drive 同步**
  - **端到端加密 `.gulucage` 快照引擎（`cageSyncService.ts`）**：
    - 导出单个笼子时：通过 Electron 主进程 `ses.cookies.get({})` 内存读取当前笼子解码后的全部 Cookie（**彻底解决 macOS Chromium `Safe Storage` 密钥因机器不同导致直接拷 `Cookies` SQLite 文件失效的致命坑**），联合 `CageProfile` 配置（含持久化 `fingerprintSeed`、自定义书签、代理节点引用/脱敏信息，及用户可选勾选包含的 Keychain 代理密码）与通过 `gulugulu-engine-host` 安全导出的该笼 Linux Home CLI 凭证快照（`~/.gemini`、`~/.claude`、`~/.claude.json`、`~/.codex`、`~/.gitconfig` 等，排除大体积缓存 `node_modules`/`.cache`），使用用户同步口令经 **`scrypt` (高成本参数) + `AES-256-GCM`** 加密封装为带版本头与 `SHA-256` 校验的 `.gulucage` 文件（`0600` 权限，支持口令可选托管至 macOS Keychain 免每次重输）。
    - 导入/恢复时：校验口令与 GCM 认证标签（错密码/篡改 100% 明确拒绝），以原子步骤恢复 `CageProfile`（含原 `fingerprintSeed` 保持指纹跨机一致）、Keychain 密码、通过 `ses.cookies.set(...)` 自动以本机 Keychain 重加密写回浏览器分区、并经 `vsock` 安全恢复该笼 Linux Home 凭证目录（恢复前强制校验路径穿越/符号链接拦截并确保目标笼处于安全静止态）。
  - **免付费证书 iCloud Drive 原生同步 + 冲突防覆盖 UI**：
    - 自动探测 macOS iCloud Drive POSIX 根目录（`~/Library/Mobile Documents/com~apple~CloudDocs/Gulugulu Cage Sync/`，100% 兼容开源 Ad-hoc 自签名版零 entitlement 崩溃，同时支持自选任意自定义文件夹如 Dropbox / Syncthing / 外接盘）；
    - 按笼独立存放 `<cageId>.gulucage` 与脱敏 `sync-manifest.json`（仅记录笼子展示名、国旗、更新时间戳、来源 Mac 设备名与密文 `SHA-256`，零明文凭据、零活体 SQLite 入云）；
    - 前端在全局设置 `⚙️` 与左侧笼子右键菜单提供 **「云端同步与备份迁移」** 面板：展示本机 vs iCloud Drive 每个笼子的版本状态（已同步 / 本地较新 / 云端较新 / 仅在云端），支持一键「加密推送至 iCloud」、「从 iCloud 恢复/导入」、「离线导出 `.gulucage`」与「离线导入 `.gulucage`」，云端与本地同时有修改时显式弹出冲突对比确认绝不静默覆盖。
  - **验收标准**：`make verify-6.2` 模拟两台独立 Mac（两套完全隔离的 `userData`、独立 Electron 分区与独立模拟 Keychain）通过共享同步目录完成全闭环：笼子 A（含真实 Cookie、独立 `fingerprintSeed`、Keychain 密码与 Linux 笼内 CLI 凭证）加密推送 → 校验同步目录中 **0 明文 Cookie/密码/凭证** → 篡改/错口令 100% 拦截 → 在「模拟 Mac B」拉取恢复后验证 Cookie（经 `ses.cookies.get` 完整存活）、`fingerprintSeed`、代理配置与 Linux 笼内 CLI 凭证 **100% 一致复现**，冲突检测防误覆盖生效，且 `verify-5.2` / `verify-updater` 全部零回归。

- [x] **Step 6.2.5：无头底座空闲自动回收与全局设置「一键释放闲置缓存」（Step 6.3 视觉重绘前最后一项后端 / IPC 收口）**
  - **两类自动轻量回收策略（`CageBrowserManager` / `CagePtyManager`）**：
    - **关闭全部终端标签触发回收**：当所有活跃/挂起 PTY 会话归零时，除把 Virtio-Balloon 目标回调至 `HEADLESS_IDLE_BALLOON_TARGET_MB`（448 MB）外，经短暂防抖（如 `2s`）自动补做一次 `engine.reclaim_memory`（`drop_caches` + Balloon 脉冲回收），避免刚跑完 CLI 留下的数百 MB Linux `buff/cache` 长期占着宿主机物理内存；
    - **终端后台空闲 60 秒自动回收**：记录最近一次 PTY 输入/输出活跃时间戳，在仍有终端开启（如常驻 `claude` / `codex` TUI）但连续 `60s` 无输入/输出活动且无正在进行的 CLI 安装时，自动执行一次低干扰 `engine.reclaim_memory`（附带冷却间隔与底座增量阈值保护，避免空跑抖动；不杀进程、不断会话、不冻结活跃 TUI），回收后立即刷新底栏与状态栏内存读数。
  - **前端 IPC 与全局设置 `🧹 一键释放闲置缓存` 按钮**：
    - 在 `desktop/src/shared/types.ts`、`desktop/src/main/index.ts` 与 `desktop/src/preload/index.ts` 暴露类型安全 `engine:reclaim-memory`（`window.gulugulu.reclaimEngineMemory()`），返回回收前后无头底座物理内存（MB）、释放量与 Guest 页缓存释放信息并同步刷新全局状态；
    - 在 `SecurityPanels.tsx` 全局设置 `settings-engine-section` 无头引擎详情区新增 **`🧹 一键释放闲置缓存`** 按钮（执行中防重复点击，完成后以单行内联反馈条展示释放前后底座内存对比，如 `✓ 已释放 520 MB 闲置缓存 · 底座 1264 MB → 744 MB`，未启动 VM 时清晰提示当前底座待命无需释放）。
  - **验收标准**：新增轻量自动化校验（或扩展 `verify-6.1` / `verify-2.4` 覆盖自动关闭终端回收、短窗口可配空闲超时自动回收与 `engine:reclaim-memory` 手动按钮端到端真实降内存），实机核验双主题下全局设置 `settings-engine-section` 按钮布局无溢出，且 `verify-6.1` / `verify-6.2` / `verify-2.4` 零回归。

- [x] **Step 6.2.6：P0/P1 底层数据持久化、引擎升级回滚与 Onboarding/发布链路加固（`/dev/vdb` 持久 `/data` 盘 + 事务回滚 + 节点池存活）**
  - **P0 独立持久化用户数据盘 `/dev/vdb`（彻底根治重启 App / 升级引擎后笼内 CLI 与凭证丢失）**：
    - 保持 `/dev/vda`（`rootfs.ext4`）继续走 `ephemeral_rootfs: true` 不可变模板（保证 `SHA-256` 校验永不破损、引擎热升级 `v0.2.1 → v0.2.2` 无损替换 OS）；
    - 在 `Sources/GuluguluCore/EngineVMManager.swift`、`EngineHostController.swift` 与 `desktop/src/main/index.ts` / `cageBrowserManager.ts` 为无头 VM 挂载第 2 块持久化磁盘 `<userData>/cages-data.ext4`（`/dev/vdb`，APFS 8 GB 稀疏文件、初始仅 ~2 MB，自动化测试可通过参数隔离至临时路径）；
    - 更新 `guest-image/engine/overlay/sbin/engine-init`：若 `/dev/vdb` 存在且未格式化则自动 `mkfs.ext4 -F -L gulu-data /dev/vdb`，否则先 `e2fsck -p` 再挂载至 `/data`（并在创建笼子前校验 `/data` 持久卷确实已挂载，挂载失败明确报错而非静默回退写入临时盘），重新执行 `make ensure-engine` 更新引擎镜像。
  - **P0 新引擎启动失败自动回滚（先启后删，绝不提前销毁旧引擎备份）**：
    - 修复 `desktop/src/main/engineOnboardingService.ts` `verifyStagedArtifactsSwapAndBoot`：将 `prevBackupDir` 清理与 `engineInstalled` / `installedManifest` 持久化提交延后至 `onEngineReadyToBoot` 真正启动就绪**之后**；若新引擎启动抛错，立即把故障新目录移走并原子将 `prevBackupDir` 恢复回 `userDataEngineDir`、重置元数据并拉起旧引擎；
    - 同步拆清 Onboarding 状态机「文件已安装 / 引擎启动中 / 启动就绪 / 启动失败（可原地重试免重复下载）」并修复空间不足释放后点「重新检测」返回值被丢弃导致按钮仍锁死的问题（`OnboardingWizard.tsx` & `engineOnboardingService.ts`）。
  - **P1 修复引擎升级后节点池服务永久失效**：
    - 清除 `desktop/src/main/index.ts` `runEngineUpdateInstall` 中误粘贴的 `managedMihomoService = null; proxyClientScanner = null; proxyNodePoolService = null;` 破坏逻辑，确保引擎升级成功、失败或取消后，节点池扫描、测速与 `mihomo` 链式代理 100% 持续可用。
  - **P1 引擎校验中取消原子性、校验失败清缓存 & 发布工作流 `SHA256SUMS.txt` 路径修复**：
    - 在 `verifyStagedArtifactsSwapAndBoot` 执行原子切换前严格检查 `signal.aborted` / `pendingAbortReason === 'cancel'`，替换开始后禁止取消，确保结束提示与磁盘状态 100% 一致；
    - 按阶段区分「网络中断（仅部分下载允许 `.part` 续传）」与「归档或组件 `SHA-256` 校验失败（必须删除损坏 `.part` 与 `.part.meta.json`、置 `canResume: false` 并返回精确错误码 `ARTIFACT_SHA256_MISMATCH` / `ARCHIVE_SHA256_MISMATCH`，避免点击重试反复复用脏缓存）」；
    - 修复 `.github/workflows/release.yml` 校验 `SHA256SUMS.txt` 工作目录路径问题：改为 `(cd dist/release && shasum -a 256 -c SHA256SUMS.txt)`。
  - **验收标准**：新增/扩展自动化组合验收（含反转复现脚本中的引擎/节点池断言）覆盖：① 笼内 A/B 各自写入 HOME 文件与 CLI 凭证 + `machine-id` → 完整停机并换新临时 `rootfs` 重启 VM → 断言 100% 存活不串笼；② 模拟新引擎启动失败 → 断言旧引擎备份完好、自动回滚并实际启动旧版成功；③ `verifying-artifacts` 阶段触发取消 → 断言界面与磁盘目录均未切换版本；④ 组件校验失败两次重试 → 断言错误码非 `NETWORK_INTERRUPTED` 且清理脏缓存重新拉取；⑤ 引擎升级 `ready`/`error`/`idle` 三种结束态后节点池与 `mihomo` 均正常可用；⑥ Onboarding 空间不足重检刷新与 `.github/workflows/release.yml` 校验命令验证通过；`verify-updater` / `verify-6.1` / `verify-6.2` 全部 PASS。

- [x] **Step 6.2.7：P0/P1 工作台防误删、编辑器/编码保护、休眠组合操作与自动化测试盲区彻底补齐**
  - **P0 废纸篓失败严禁静默降级永久删除**：
    - 修复 `desktop/src/main/workspaceFileService.ts` `deleteEntry`：移除 `shell.trashItem()` 失败后自动 fallback `fs.promises.rm(..., { recursive: true })` 的高危逻辑；移入废纸篓失败直接保留原件并返回清晰中文错误，仅在前端明确展示笼名/项目/相对路径并经用户显式二次确认「永久删除（不可恢复）」时才允许调用永久删除。
  - **P1 非 UTF-8（GBK / GB18030 / UTF-16 等）文件编码无损保护**：
    - 修复 `desktop/src/main/workspaceFileService.ts` 读写逻辑：先执行严格 UTF-8 校验（`TextDecoder('utf-8', { fatal: true })`），对非 UTF-8 文件支持无损识别与保留原编码读写（或明确进入只读保护态并提示编码，严禁静默转 `` 覆盖破坏原文件字节）。
  - **P1 防误删与编辑器全链路防丢草稿加固**：
    - **切笼防误删旧笼文件**：`WorkspaceFileTreePanel.tsx` 监听 `activeCage?.id` 变化及卸载时立即清空 `pendingDelete` / 重命名 / 新建态，并在 `confirmDelete` 提交前强制核验 `target.cageId === activeCage?.id`；
    - **右键删除谷歌笼子二次确认**：`App.tsx` 右键「删除此谷歌笼子…」不得直接触发销毁，先弹出确认对话框列出笼名、活跃终端与未保存草稿影响（默认取消，并区分卸载 Mac 目录与删除笼内数据）；
    - **退出 / 卸载目录 / 删笼统一拦截未保存草稿**：收集所有笼（含后台笼）Monaco 脏标签并提示「保存 / 放弃 / 取消」；
    - **修复 Monaco 3 项高危边界 Bug（`MonacoEditorPanel.tsx`）**：① 外部删除未保存文件时保留最后一份内存内容并提示另存/恢复，点击 `×` 或横幅关闭不得静默销毁；② 重命名 `a.ts → b.ts` 后再新建同名 `a.ts` 时使用稳定文档标识/同步迁移模型 URI，绝不释放 `b.ts` 仍在使用的模型；③「保存并关闭」期间继续键入时校验保存前后模型 `versionId`，内容已变化则保留标签并保持未保存态，绝不丢最后几行。
  - **P1 休眠组合操作、唤醒异常隔离、终端复用与侧栏状态修正**：
    - **休眠后 `⌘T` / `createTab()` 保留原标签**：`cageBrowserManager.ts` `createTab()` 与 `wakeCage()` 共用恢复函数，遇到 `hibernated` 笼子先完整恢复 `hibernatedTabUrls`（失败时保留恢复列表不清空），再追加新标签；
    - **休眠 + 系统合盖叠加恢复 & 单笼异常隔离**：记录每笼待复检标记，使手动休眠的笼子经系统 `suspend/resume` 后再次切回唤醒时自动完成复检并解除 `sleep_guard` 恢复联网（同时严格保留用户手动 Kill Switch）；`resume` 循环内每笼独立 `try/catch`，`finally` 仅按当前 `powerCycleEpoch` 复位，防止笼 A 抛异常拖死笼 B 和全局健康检查；
    - **终端复用跳过已退出 Bash**：`TerminalSplitPanel.tsx` 右键打开 Bash 时仅复用仍在运行中的同类型活跃会话，若旧 Bash 已 `exit` 则保留旧输出并新建可输入的活跃 Bash 会话；
    - **侧栏在线计数修正**：`App.tsx` 排除已休眠的笼子，准确反映当前真实在线可交互笼数。
  - **修复现有自动化测试盲区 & 新增跨模块组合操作回归套件（`make verify-6.2.7`）**：
    - 修复 `desktop/src/main/verifyStep44.ts` 三处测试盲区：① 将错误的 `window.__guluguluMonacoDiag` 修正为 `window.__guluMonacoDiagnostics?.getActiveDiagnostic?.()` 并移除 `lines > 0 ? 1 : 0` 假阳性兜底；② 打包版终端检查改为真正向可见 PTY 会话写入随机标记并读回同一会话输出；③ 套接字采集严格区分「采集成功且 0 泄漏」与「PID 缺失/采集失败」；
    - 新增 `desktop/src/main/verifyStep627.ts` + `scripts/verify-step-6.2.7.sh` + `make verify-6.2.7`（完整吸收并反转 `gulugulu-repro.mjs` 全部桌面断言），端到端验证：废纸篓失败拦截不硬删、GBK 文件只追加字符无损保护、切笼清 `pendingDelete` 防误删、退出/卸载目录/删笼草稿保护、外部删文件保留草稿、重命名+同名新建模型不串扰、保存中继续输入不丢行、休眠前 3 页 → 休眠后 `⌘T` 得 4 页、休眠叠加合盖唤醒恢复联网、单笼唤醒异常不拖垮同批笼、已退出 Bash 再打开可正常输入；全量历史套件（`verify-3.3` / `verify-4.3` / `verify-4.4` / `verify-5.2` / `verify-6.1` / `verify-6.2` / `verify-updater`）100% PASS。

- [x] **Step 6.3：全应用 UI 视觉重绘（设计系统全面升级）+ 全新 macOS App Icon 换装与 `v1.2.0` 发布收官**
  - **执行时机与架构边界**：在 Step 6.1、Step 6.2、Step 6.2.5、Step 6.2.6 与 Step 6.2.7 全部合并、所有 v1.2 业务功能、P0/P1 稳定性加固与 `window.gulugulu.*` IPC 契约完全定型后专门执行（优先使用顶级视觉审美模型如 Opus 5.5）；**严格限定只改动渲染层表现（`desktop/src/renderer/`、`styles.css`）、图标资源（`Resources/GuluguluCage-icon.svg` & `.icns`）与更新器图标刷新脚本，零触碰 `Sources/`、`guest-image/` 与主进程业务逻辑**。
  - **全应用统一设计系统重绘（Graphite & Iris 双主题三态 Token + 统一线条图标系统）**：建立面向 Apple Silicon 开发者的现代 macOS 原生质感 Design System（`styles.css` + `Icons.tsx`），统一浅色（Porcelain Day）/ 深色（Graphite Night）/ 跟随系统三态表面层级、细微 1px 半透明发丝边框、语义色（Iris 品牌色、Mint 在线绿、Coral 熔断红、Amber 告警琥珀、Slate 休眠中性灰）、`tabular-nums` 等宽指标字阶、圆角分层阴影及尊重 `prefers-reduced-motion` 的微动效，以 52 枚 16×16 `1.4px` 笔画统一线条图标替换全界面零散 Emoji 装饰（保留国旗徽章），并同步对齐 Monaco Editor 与 `xterm.js` 双主题底色；一次性重绘主工作台三态（顶栏/侧边栏/底栏/文件树/编辑器含非 UTF-8 只读横幅/终端栏/浏览器栏与六维锁区自检熔断卡）、Onboarding 向导、新建/编辑笼子与订阅节点池/混搭链式代理弹窗、iCloud 同步与冲突对比弹窗及全局设置 Popover；严守 `WebContentsView` 容器坐标精度、`setModalOpen` 零遮挡机制与 `1080×680` 最小窗口零溢出红线。
  - **删笼确认框消歧义清单（真机验收优化）**：重构 `App.tsx`「确认删除此谷歌笼子？」二次确认弹窗，消除原先两张并列圆角卡片易被误认为“二选一可点击单选项”的视觉歧义，改为单一信息容器内的**「删除影响范围清单」**（以清晰状态图标与胶囊标签分行列出 **`不会删除`：Mac 本地项目目录 · 仅卸载挂载，宿主机源码 100% 保留** 与 **`永久销毁`：彻底删除笼内数据（浏览器分区 Cookie 与 Google 登录态、Linux 笼内持久化 Home、CLI 登录凭证、笼子配置及 macOS Keychain 代理密码，不可恢复）**），保留目标笼名、活跃终端与未保存草稿只读摘要条及默认聚焦「取消」。
  - **新 App Icon 换装与一键更新即时刷新**：更新 `Resources/GuluguluCage-icon.svg`（遵循 macOS Big Sur / Sequoia 824px 超椭圆规范：深邃靛蓝玻璃质感底座 + 精密银色几何隔离笼拱顶 + 灵动薄荷青核心光球与上升气泡，1024px 至 16px/32px 均高辨识度）并通过 `make build-icon` 重建多分辨率 `Resources/GuluguluCage.icns`，同步在 `Icons.tsx`（`IconBrandMark`）/ `App.tsx` / `OnboardingWizard.tsx` 更新视觉同源的左上角品牌标识；在 `desktop/src/main/appUpdateService.ts` 原位原子替换脚本（`Atomic swap complete` 后、`/usr/bin/open` 重启前）补充免权限 `touch` 与 `lsregister -f` 刷新 macOS LaunchServices 图标缓存，确保用户通过应用内一键更新升级 `v1.2.0` 后 Dock 与 Finder 立即呈现新图标。
  - **验收标准**：双主题（浅色/深色）× 多分辨率（`1080×680` / `1440×900`）全页面实机截图肉眼审图零瑕疵，全量构建与自动化验收套件（`make build-icon` / `make build-desktop` / `verify-4.3` / `verify-5.2` / `verify-6.1` / `verify-6.2` / `verify-6.2.5` / `verify-6.2.6` / `verify-6.2.7` / `verify-updater`）100% 零回归通过，退出后 `0` 孤儿进程。

- [x] **Step 6.3.1（`v1.2.1`）：新手引导 Step 2 完整接入「一键扫描 Clash / 订阅节点池 / 混搭链式代理」& 老用户兼容引擎升级直回工作台**
  - **Onboarding Step 2 完整复用 `ProxyConfigSection`（`OnboardingWizard.tsx` / `ProxyConfigSection.tsx` / `App.tsx`）**：将新手引导 Step 2 原先简陋的手动 `SOCKS5 / HTTP` 表单升级为与主工作台「新建谷歌笼子」100% 同源的 `ProxyConfigSection`，支持本机客户端一键只读扫描（Clash Verge Rev / Clash Party / Mihomo Party / FlClash / ClashX / Stash / Surge 等）、导入机场订阅与分享链接（VLESS / VMess / Trojan / SS / Hysteria2 / TUIC 等）、节点池搜索测速与点选自动联动目标国家/时区/语言、单节点及双跳混搭链式代理（机场中转 × 静态住宅落地），并完整保留手动 `SOCKS5 / HTTP / Mock`、「先测速 & 验证出口国家」与全部历史 `data-testid`。
  - **老用户升级兼容引擎升完即回主工作台（`engineOnboardingService.ts` / `index.ts` / `OnboardingWizard.tsx`）**：当检测到本地已存在至少 1 个持久化笼子（`existingCageCount > 0`），仅因旧版引擎 `< v0.2.2` 进入 Step 1 升级时，清晰提示原有笼子、Cookie 与代理配置完整保留，并在 Step 1 升级至 `v0.2.2+` 启动就绪后自动调用 `skip-to-workbench` 关闭向导、恢复全部原有笼子直接进入主工作台（附显式「进入工作台」兜底按钮），不再强迫老用户重走 Step 2 多建笼子。
  - **验收标准**：`1080×680` 与 `1440×900` × 深浅双主题实机审图无溢出、无底部按钮裁切；`make verify-4.1` 扩展覆盖 Onboarding 阶段节点池扫描/导入/`mihomo` 测速/双跳链式建首笼及老用户 `v0.2.0 → v0.2.2` 升级自动回工作台断言，`make build-desktop` / `verify-4.1` / `verify-4.3` / `verify-5.2` / `verify-6.2.6` / `verify-updater` 全部 PASS 且退出后 `0` 孤儿进程。

- [x] **Step 6.3.2（`v1.2.2`）：Passkey 优雅降级防卡死 + 锁区临时 Chrome 通行密钥助手（含登录后一键同步 Cookie 回笼子并自动焚毁）**
  - **层 1：Passkey 能力优雅降级防卡死（`cageLockPreloadBuilder.ts` / `cageBrowserManager.ts`，BotGuard 隐身零破坏）**：
    - 递增 `preloadSig` 版本号（`v: 5 → 6`）自动刷新既有笼子会话 Preload；在主世界隐身脚本中保持 `Function.prototype.toString` 原生 `[native code]` 签名伪装与零全局变量暴露，覆写 `PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()`、`isConditionalMediationAvailable()` 为 `Promise.resolve(false)`，并将 `PublicKeyCredential.getClientCapabilities()` 中的 `userVerifyingPlatformAuthenticator`、`conditionalGet`、`conditionalCreate`、`hybridTransport`、`passkeyPlatformAuthenticator` 明确置为 `false`；
    - 仅当 `navigator.credentials.get(options)` / `create(options)` 传入含真值 `publicKey` 的对象时拦截，立即返回标准 `Promise.reject(new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'))` 防止 Electron 无限挂起（绝不干扰密码或非 `publicKey` 凭证），并通过零全局泄漏的安全通道通知主进程记录当前笼标签页的 `passkeyChallengeDetectedAt` / URL。
  - **层 2：主进程「锁区临时 Chrome 通行密钥助手 + 一键同步登录态回当前笼」服务（`passkeyChromeAssistant.ts` / `cageBrowserManager.ts` / `index.ts` / `preload/index.ts`）**：
    - **Fail-Closed 强前置门禁**：严格校验目标笼存在、已激活且 `preflightStatus === 'passed'`、`!hibernated`、`!killSwitchEngaged`、拥有有效 `localProxyPort`（`socks5://127.0.0.1:<port>`），且目标 URL 符合 `https://` 协议白名单（默认安全设置入口固定为 `https://myaccount.google.com/security`，拒绝 `http://`、`file://`、`javascript:`、`chrome://` 等）；按序探测本机 Google Chrome / Chrome Canary / Brave / Microsoft Edge（支持 `GULUGULU_PASSKEY_CHROME_BIN` 注入测试），未安装时返回明确中文提示且**严禁静默回退 Safari**；
    - **零泄漏启动、中间态 URL 自动净化防 400、登录全程零 CDP 干扰与一键无损回迁焚毁**：在每个标签导航监听中记录非 Google 会话中间态挑战/授权页的干净 `https://` 入口 `lastCleanEntryUrl`（当点击「在锁区 Chrome 打开当前页」且当前 URL 为含 `TL`/`part`/`dsh`/`rapt`/`flowName` 或 `/signin/challenge/`、`/signin/oauth/.../consent` 的中间态 URL 时，优先净化回退至 `lastCleanEntryUrl`，无历史干净入口则降级至干净 `ServiceLogin`，杜绝空白 Chrome 续接原 Electron `__Host-GAPS` 状态令牌报 `400`）；创建 `0700` 独立临时目录 `/tmp/gulu-passkey-*` 并在 `127.0.0.1` 分配空闲随机 `debugPort`，通过 `child_process.spawn`（`detached: true, stdio: 'ignore'`，注入 `TZ=<cage.timezone>` 与 `LANG`）精确跟踪 PID（每笼单实例），强制携带 `--user-data-dir`、`--proxy-server=socks5://127.0.0.1:<localProxyPort>`、`--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`、`--disable-quic`、`--disable-features=AsyncDns,DnsOverHttps`、`--lang`、`--no-first-run`、`--no-default-browser-check`、`--no-service-autorun`、`--disable-sync`、`--remote-debugging-port=<debugPort>`、`--remote-debugging-address=127.0.0.1`、`--new-window`（**严禁添加 `--enable-automation` 与可能干扰 macOS Touch ID 的 `--password-store`，登录全程 0 CDP 连接**）；仅在用户点击「同步登录态回笼子并关闭」时直连本机回环 `http://127.0.0.1:<debugPort>/json/version` + 原生 RFC6455 WebSocket 瞬态执行 `Storage.getCookies`（5s 超时、读完即断），严格保留 `__Host-`（无 `domain`、`https://`、`path='/'`）、host-only vs `.domain` 通配域、`SameSite`（`Strict`/`Lax`/`None`）、`HttpOnly`、`Secure` 与会话/持久过期属性写入目标笼 `persist:cage-<id>` 并 `flushStore()`（0 Cookie 防误关保护、0 串笼、0 明文 Cookie 日志），随后立即终止临时 Chrome 进程组、`rmSync` 焚毁临时目录，并将停留在中间态挑战/授权页的笼内标签自动导航回 `lastCleanEntryUrl`（或合法 `https://` `continue` 目标页 / `myaccount.google.com`，普通页则原地刷新）；子进程自退、点击「仅关闭并清理」、笼子休眠/删除或 App 退出时同样 100% 彻底清理。
  - **层 3：渲染层极简克制提示条（`App.tsx` / `styles.css`，严格遵循 `unslop` Graphite & Iris 设计系统）**：
    - 仅在命中 Google 通行密钥挑战页（如 `accounts.google.com` 下 `/challenge/pk`、`/challenge/sk`、`/signin/v2/challenge/pk` 等）、当前笼标签页近期触发 `passkeyChallengeDetected` 且未手动关闭、当前笼有运行中锁区临时 Chrome 会话、或刚完成登录态同步反馈时，于地址栏/书签栏正下方展示 `12px` 单行提示条，并联动 `scheduleViewportBoundsSync()` 精确下移/恢复 `WebContentsView` 视口坐标零遮挡；
    - 常规态展示 `内置内核无法直接唤起系统通行密钥` + `去安全设置添加 2FA` + `在锁区 Chrome 打开当前页`（仅合法 `https://` 页显示）+ 关闭 `×`（切到非挑战页自动收起）；运行态展示状态绿点 + `锁区 Chrome 运行中（<时区> · 127.0.0.1:<port>）` + 零宽度抖动（`.hold-width-btn`）的 **`同步登录态回笼子并关闭`**（`同步中…`）+ **`仅关闭并清理`**；同步完成后展示绿色简洁反馈 `已同步 N 条登录态到当前笼子并销毁临时 Chrome` + `×`；启动或同步提示内联展示（零弹窗打扰）。
  - **验收标准**：`desktop/src/main/verifyStep632.ts` + `scripts/verify-step-6.3.2.sh` + `make verify-6.3.2` 端到端验证 Passkey 能力降级与 `< 500ms` `NotAllowedError` + `[native code]` 伪装、提示条与 `WebContentsView` 坐标同步、熔断/休眠/Kill Switch/非法 URL 门禁拦截、临时 Chrome 启动参数（含 `--remote-debugging-address=127.0.0.1` 且无 `--enable-automation`）与登录期 0 CDP 请求、0 Cookie 防误关闭保护、多类型 Cookie（`__Host-GAPS` host-only、`.google.com` `SID`/`__Secure-1PSID`、会话 Cookie、非法项过滤）无损回迁 + 跨笼 `0` 串笼 + 控制台/报告 `0` 明文 Cookie 值泄漏 + 自动销毁临时 Chrome 与刷新笼内页，以及自退/仅关闭/休眠/删笼/退出应用后 `0` 孤儿进程与 `0` 残留 `/tmp/gulu-passkey-*` 目录；双主题 × `1080×680` & `1440×900` 实机截图审图（常规态 / 运行双按钮态 / 同步成功态）零截断、零遮挡、零按钮抖动；`make build-desktop`、`make verify-6.3.2`、`make verify-fingerprint`、`make verify-4.3`、`make verify-6.2.7` 全量 PASS。
