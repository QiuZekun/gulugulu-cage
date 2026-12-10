# Gulugulu Cage 第一版（v1.0）敏捷开发计划

本计划严格对应 [docs/PRD.md](./PRD.md)（v1.2 **「单共享微内核底座 + 多账号 Linux Namespace 硬隔离笼子」**超低内存架构），摒弃传统「先画完所有外壳最后调底座」的瀑布流，采用**「先做核心技术拆雷（Spike PoC）→ 再按每做完一刀自己当天就能真正在用（Dogfooding）的 4 个垂直里程碑」**拆解为 **24 个可独立验收的小步骤**。

---

## 阶段零：核心技术拆雷探路（Spike / PoC —— 优先消灭最大不确定性）

> **阶段目标**：不写任何复杂业务 UI，用最简原型验证全项目最关键的 3 个硬指标：**「单底座空载内存真的只有 ~200MB 吗？」**、**「双 Namespace 绑不同代理真的 100% 零泄漏且互不干扰吗？」**、**「`VZVirtualMachineView` 跑 Chromium 刷 Gemini 网页版手感真的丝滑吗？」**
>
> **技术落地设计文档**：详见 [docs/SPIKE.md](./SPIKE.md)（含本机免 Xcode 构建签名流水线、Debian 6.12 `arm64` 极简底座裁剪、双 `netns` + 内置双 Mock / 真实代理验证架构及 `< 100ms` Wayland 瞬切方案）。

- [x] **Step 0.1：初始化 Swift 6 + SwiftUI 最小宿主工程与虚拟化签名**
  - 建立 macOS 14.0+ (`arm64`) 工程，配好 `com.apple.security.virtualization` Entitlements 与 `Makefile` 本地一键自签名构建脚本。
  - **验收标准**：成功拉起一个不带默认 NAT 网卡的最小 `linux_arm64` 测试内核，开启 `VZVirtioTraditionalMemoryBalloonDeviceConfiguration`，确认宿主机空载新增内存稳定在 ~200MB 左右。

- [ ] **Step 0.2：验证「单底座内双 `netns` 独立代理 + 物理级 Kill Switch」PoC**
  - 在该测试底座内创建 `netns-a`（绑定代理 A）与 `netns-b`（绑定代理 B），流量经 `tun` + `vsock` 转发至宿主机用户态代理通道，Root Namespace 保持零公网路由。
  - **验收标准**：`netns-a` 与 `netns-b` 同时请求 `ifconfig.me` 与 DNS 检测接口，分别精准显示各自代理的国家 IP 与远端 DNS；拔掉代理 A 后，`netns-a` 瞬间 100% 断网，绝不回退宿主机英国宽带 IP，且丝毫不影响 `netns-b` 正常上网。

- [ ] **Step 0.3：验证「`VZVirtualMachineView` 高清 Chromium + 多工作区 0.1s 瞬切」PoC**
  - 在底座内跑起极简无边框 Wayland 合成器，分别在 `netns-a` 和 `netns-b`（外加各自独立的 `mntns` 挂载不同 `/etc/localtime` 时区）里各拉起一个 Chromium 打开 `gemini.google.com` 与 `browserleaks.com`。
  - **验收标准**：SwiftUI 窗口拖拽缩放时 Chromium 自动适配 Retina 高清分辨率、60fps 滚动顺畅；通过 `vsock` 发指令在两个工作区之间切换耗时 < 100ms，且两边浏览器检测到的时区、IP、WebRTC、Geolocation 封禁状态 100% 符合预期。

---

## 里程碑一（v0.1）：「能安全锁区刷 Gemini 网页版」的最小养号可用版

> **交付价值**：做完这一阶段，**你当天就可以把真实的印度/美国 Google 账号安全登进去日常刷 `gemini.google.com` 稳定养号了**，多开内存比 Claude-Cage 省 75%！

- [ ] **Step 1.1：构建极简可复现的 `gulugulu-engine` 基础系统镜像脚本**
  - 在 `guest-image/` 下编写自动化构建脚本，裁剪精简版 Debian Minimal `arm64`（剔除所有冗余后台服务），预装轻量 Wayland 合成器、Chromium、中文字体、`fcitx5-pinyin` 中文输入法及基础运行库，使用 `zstd` 压缩控制在 ~350-450MB。
  - **验收标准**：脚本可一键产出标准引擎镜像，冷启动至 Wayland 就绪耗时 < 4 秒。

- [ ] **Step 1.2：固化 Chromium「防 Google 归属地漂移」托管策略与 Mac 键位映射**
  - 配置 `/etc/chromium/policies/managed/gulugulu_lock.json`：全局禁止 HTML5 `Geolocation`、锁定 WebRTC `disable_non_proxied_udp`、预置顶栏书签（`Gemini`、`AI Studio`、`查账号归属地 policies.google.com/terms`、`IP/DNS 泄漏自检`）。
  - 完成 Wayland / Chromium 层的 Mac 快捷键映射（`Cmd+C/V/X/A/T/W/R/L`）与中文输入调优。
  - **验收标准**：在笼内刷 Gemini 网页版输入中文自然，`Cmd+C/V/T/W` 与 Mac 原生 Chrome 手感一致。

- [ ] **Step 1.3：开发底座编排守护进程 `gulugulu-engined`（Namespace 笼子生命周期 & `cgroup` 冷冻）**
  - 通过 `vsock` 接收宿主机 RPC 指令，按账号 ID 动态创建五重隔离笼子（`netns` + `mntns` + `utsns` + `pidns` + `ipcns`）并纳入独立 `cgroup v2`：
    - 独立持久化 `/data/cages/<id>/home`（隔离 Chromium Profile）；
    - 独立 bind-mount `/etc/localtime`（锁定目标国时区如 `Asia/Kolkata`）、独立随机持久化 `/etc/machine-id`、注入对应 `LANG` 与 Chromium `--accept-lang`（如 `en-IN`）；
    - 支持一键 `cgroup.freeze` 冷冻/解冻后台闲置笼子及双向文本剪贴板同步（仅同步当前前台激活笼子，严禁跨笼广播）。
  - **验收标准**：同时拉起印度与美区两个笼子，验证彼此完全看不见对方的进程、文件、`127.0.0.1` 端口与剪贴板；冷冻其中一个笼子后其 CPU 立即归零。

- [ ] **Step 1.4：实现 `CageProfile` 数据模型、国家预设模板与「启动前锁区一致性熔断器」**
  - 在 Swift 宿主机端实现账号笼子配置的增删改查与敏感代理密码 Keychain 存储，内置常见国家模板（🇮🇳 印度、🇺🇸 美国、🇯🇵 日本、🇸🇬 新加坡、🇹🇷 土耳其、🇹🇼 台湾等）。
  - 实现 **Pre-flight Region Guard**：启动/激活笼子前先走绑定代理实测出口 IP 国家与 ASN；**若出口国家与该笼子设定的目标锁区国不符（或代理断连），立即红灯拦截并禁止联网**，同时在上游代理不支持 UDP 时自动下发禁 QUIC 规则。
  - **验收标准**：给「🇮🇳 印度笼子」故意配一个英国或美国代理，点击启动 100% 触发红色拦截弹窗。

- [ ] **Step 1.5：搭建 v0.1 极简原生窗口（左侧多账号切换栏 + 顶部锁区 HUD + 右侧高清浏览器）**
  - 实现左侧 Google 账号笼子列表（国旗、名称、运行/冷冻状态、新建与编辑代理弹窗）、顶部锁区安全态势栏（目标国绿盾、打码出口 IP、笼内时区、引擎总内存）与主区 `VZVirtualMachineView` 浏览器面板。
  - **验收标准**：v0.1 完整跑通！实测同时打开 3～4 个不同国家 Google 账号刷 Gemini 网页版，总内存稳定在 2.5GB 以内，切换账号 < 0.1 秒。

---

## 里程碑二（v0.2）：「打通 `agy` CLI + 本地项目隔离挂载」双核闭环版

> **交付价值**：把 **Google Antigravity CLI (`agy`)** 关进同一个锁区笼子里，实现**「一次网页登录，终端一键同源授权，直接改 Mac 本地代码」**，你的两大核心日常场景 100% 闭环！

- [ ] **Step 2.1：引擎镜像集成 `agy` CLI 与开发环境工具链**
  - 在引擎镜像只读共享层预装官方 `linux_arm64` 版 **Antigravity CLI (`agy`)**、Node.js LTS、Python 3、Git、ripgrep（所有账号共享同一份二进制物理内存页，每个笼子的 `~/.gemini/antigravity-cli` 配置与凭证则独立存储在各自 `/data/cages/<id>/home` 下）。
  - **验收标准**：任意笼子内执行 `agy --version` 秒响应，且笼子 A 与笼子 B 的 `agy` 登录凭证完全隔离。

- [ ] **Step 2.2：实现按笼子精确隔离的 VirtioFS 本地项目挂载**
  - 将用户为某个笼子显式授权的本地代码文件夹（及该笼子专属的网页上传/下载中转夹）通过 VirtioFS 传入底座，再由 `gulugulu-engined` **仅 bind-mount 到该指定笼子的 `mntns` `/workspace/<project>` 下**。
  - **验收标准**：笼子 A 只能读写授权给 A 的项目目录，既看不见宿主机 `~`/`~/.ssh`，也看不见授权给笼子 B 的其他项目目录；Chromium 里点击上传文件可直接选到中转夹或工作区文件。

- [ ] **Step 2.3：实现 `vsock` 多会话 PTY 服务与 `SwiftTerm` 原生终端面板集成**
  - 在 `gulugulu-engined` 中支持直接 `setns` 进入指定笼子的全部 Namespace 开启伪终端（PTY），宿主机侧引入开源原生组件 `SwiftTerm` 实现多 Tab 终端面板、窗口大小同步（`SIGWINCH`）与 `[✦ 启动 agy]` 快捷按钮。
  - **验收标准**：在 SwiftUI 分屏下方终端里运行 `agy` TUI 界面流畅无闪烁，终端内执行 `date` 与 `curl ifconfig.me` 输出的时区和 IP 与上方同笼浏览器完全一致。

- [ ] **Step 2.4：打通同笼 OAuth 自动路由（终端点登录 → 同笼 Chromium 秒弹窗）**
  - 在笼内注册自定义 `/usr/local/bin/xdg-open` 与 `$BROWSER` 脚本：当 `agy` 发起 Google OAuth 登录 URL 时，自动通知当前笼子内的 Chromium 打开新标签页，直接复用已登录的该国 Google 账号完成认证与 `127.0.0.1` 回调。
  - **验收标准**：在已登录印度 Google 号的笼子终端里首次敲 `agy`，右侧浏览器自动弹出授权页，点一下确认即刻登录成功，全程零跨区风险。

---

## 里程碑三（v0.3）：「All-in-One 一体化工作台」体验完全体

> **交付价值**：补齐原生文件树、内置代码编辑器与三态布局切换，无需再切出外部编辑器，完整对齐并超越 `Claude-Cage` 的一体化工作台体验。

- [ ] **Step 3.1：实现顶部三态工作区布局秒切与分栏记忆**
  - 支持一键切换 **`[🌐 Gemini 网页全屏]`**（隐藏代码区，沉浸聊网页）、**`[⚡️ 网页 + agy 分屏]`**（左文件树 + 中编辑器/终端 + 右浏览器并排）、**`[💻 纯代码开发]`**（收起右侧浏览器并可选自动挂起网页渲染省内存）。
  - **验收标准**：三种模式快捷键与按钮秒切无卡顿，拖拽分栏比例自动持久化保存。

- [ ] **Step 3.2：开发原生项目文件树面板（含 `FSEvents` 实时刷新）**
  - 展示当前笼子授权挂载目录的文件树，支持展开/折叠、新建文件或目录、重命名、删除、在 Finder 中显示；接入 macOS `FSEvents` 监听，当 `agy` 在笼内生成或删除文件时界面自动实时更新。
  - **验收标准**：终端里 `agy` 新建 5 个代码文件，左侧文件树在 300ms 内自动刷新展示。

- [ ] **Step 3.3：集成原生轻量代码编辑器（`CodeEditSourceEditor`）**
  - 引入基于 Tree-sitter 的纯 Swift 开源编辑器组件 `CodeEditSourceEditor`，直接在宿主机侧零延迟读写挂载目录代码：支持多文件 Tab、主流语言语法高亮、行号、页内搜索、`Cmd+S` 保存，以及外部被 `agy` 修改后的自动无感热重载。
  - **验收标准**：打开千行代码文件帧率满 120fps，与下方 `agy` 终端协同改码无读写冲突、内存增量极低。

---

## 里程碑四（v1.0）：新手引导、异常韧性与开源发布打包

> **交付价值**：让任何一个下载 `.dmg` 的开源用户都能零门槛用起来，抗住断网、合盖休眠等极端边缘场景。

- [ ] **Step 4.1：实现首次打开 Onboarding 引擎下载器与「养号防改区提示卡」**
  - 首次启动检测到未安装 Engine 镜像时，弹出原生引导向导：一键带进度断点续传拉取（或手动选择本地离线镜像包导入）并做 `SHA-256` 校验；创建首个笼子时附上简明「Google 账号防改区三原则」提示。
  - **验收标准**：清空本地 Application Support 目录模拟全新用户，从首次打开到跑起第一个笼子全流程顺畅。

- [ ] **Step 4.2：完善运行期代理掉线监控、热重连与 Mac 休眠唤醒（Sleep/Wake）保护**
  - 后台轻量巡检活跃笼子的代理连通性：一旦节点挂掉，顶部 HUD 立刻变红提醒（底层 `netns` 已自动断流不漏包），支持更换代理节点后免重启热恢复。
  - 监听 macOS `NSWorkspace.willSleepNotification` / `didWakeNotification`，确保 MacBook 合盖休眠再异地开盖唤醒时，先完成代理连通与出口国家重验再恢复笼内网络，并校准系统时钟。
  - **验收标准**：模拟运行中途断代理、Mac 合盖再唤醒，全过程抓包验证 0 真实 IP 数据包泄漏。

- [ ] **Step 4.3：全链路红蓝对抗验收、开源文档与 `.dmg` 签名打包流程**
  - 在非目标国真实宿主机环境（如 `Europe/London` + `en-GB`）下对多国并发笼子做完整泄漏、跨笼隔离与内存压测（确认 4 笼并发内存 ≤ 3GB）。
  - 编写开源版 `README.md`（产品截图、低内存架构原理图、Google 防改区指南、源码构建说明）及 `.dmg` 自动化打包/公证脚本，发布 v1.0.0 Release。
  - **验收标准**：另一台干净的 Apple Silicon Mac（macOS 14+）安装 `.dmg` 后可开箱完成多 Google 账号隔离养号与 `agy` 开发全流程。
