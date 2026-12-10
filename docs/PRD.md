# Gulugulu Cage 产品需求文档（PRD）

- **文档版本**：v1.2（低内存终定稿：OrbStack 式「单共享微内核底座 + 多账号 Namespace 硬隔离笼子」架构）
- **产品名称**：Gulugulu Cage（咕噜咕噜笼子）
- **产品形态**：开源 macOS 原生桌面软件（All-in-One Google 账号锁区养号与 AI 开发隔离工作台）
- **开源协议**：MIT（沿用仓库现有 `LICENSE`）
- **硬件与系统要求**：仅支持 Apple Silicon（M1 及以上，`arm64`），最低支持 **macOS 14.0 Sonoma**

---

## 一、产品定位（一句话定义）

**Gulugulu Cage** 是一款专为 Apple Silicon Mac 打造的超轻量开源原生 **Google 账号锁区养号与 AI 工作台**：借鉴 OrbStack 的**「单一共享 Linux 微内核底座 + 多账号 Linux Namespace 容器级硬隔离」**架构，在把多开内存占用砍掉 **75%+** 的同时，为每个 Google 账号提供**独立虚拟网卡与强制代理隧道（零泄漏断流保护）+ 全套目标国环境特征锁定（时区/语言/远端 DNS/禁硬件定位）**，并在单一原生窗口内无缝集成**高清隔离浏览器（畅用 Gemini 网页版）**与**终端 + 代码编辑器 + 文件树（畅用 Antigravity CLI `agy`）**，彻底防止跨区 Google 账号（如肉身在英国/国内，养印度/美国/日本号）发生归属地漂移（被强制改区）。

---

## 二、竞品调研与差异化分析

围绕「在 Mac 上长期稳定养多个不同国家的 Google 账号（防改区/防漂移），同时高频使用 **Gemini 网页版** 与 **Antigravity CLI (`agy`)**，且不把 Mac 内存吃爆」这一核心诉求，市面上现有软件对比如下：

| 类别 / 代表软件 | 核心做法 | 优点 | 缺点与痛点（为什么不满足我们的场景） |
| :--- | :--- | :--- | :--- |
| **1. 跨平台多 VM 工作台**<br>代表：`Lee-xeo/Claude-Cage` | Go + 捆绑 Lima 起完整 Debian 13 虚拟机 + React Web 套壳界面 | - 验证了「虚拟机隔离 + 独立代理 + 一体化终端/编辑器/浏览器」的极高实用性 | - **内存占用巨大（实测单开 ~4GB）**：Web 套壳 + Lima + 完整 Debian 13；若同时养 3～4 个账号起多个 VM 就要吃掉 12～16GB 内存，普通 Mac 根本扛不住<br>- **专为 Claude 设计，未覆盖 Google 改区信号**（如 QUIC/UDP 443 旁路、EDNS 地理位置泄漏、HTML5 Geolocation 封禁、`Accept-Language` 精细锁定）<br>- **内置浏览器只是配角**：仅用于点一次 OAuth，重度刷 Gemini 网页版画质与交互体验欠佳 |
| **2. 商业指纹浏览器**<br>代表：AdsPower、MoreLogin、比特浏览器 | 魔改 Chromium 内核隔离浏览器指纹，单窗口绑代理 | - 网页端防关联与养号成熟，内存相对可控 | - **致命短板：只能跑网页，跑不了 `agy` CLI！** 一旦在指纹浏览器（印度 IP）刷 Gemini 网页版，同时在 Mac 终端（英国环境）跑 `agy` 登录同一个 Google 号，同账号瞬间出现「印度网页 + 英国 CLI」跨洲分身，加速触发 Google 风控与改区<br>- 闭源商业 SaaS，多环境按月按席位收费 |
| **3. 安全策略型 AI 沙盒**<br>代表：`hackyguru/clawcage`、`enclave` (`sandbox-exec`) | - `clawcage`：Tauri + 无状态 VM + MITM 流量解密<br>- `enclave`：macOS Seatbelt 目录限制 | - 防止 AI 误删宿主机文件或偷读本地隐私目录 | - **不解决 Google 养号锁区**：`clawcage` 默认重启清空磁盘（留不住养号 Cookie），且 MITM 篡改 TLS 指纹极易触发 Google 验证码；`sandbox-exec` 共享宿主机英国时区、语言与系统 DNS，毫无锁区能力 |
| **4. 通用 Mac 虚拟化底座**<br>代表：OrbStack、Lima、UTM | 提供高性能 Linux 虚拟机或容器引擎 | - OrbStack 证明了「单轻量 VM 底座跑多隔离容器」在 Mac 上能做到极致低内存与秒开 | - **零防风控与养号开箱能力**：默认走宿主机 NAT 网络（宿主机代理一抖即暴露英国真实宽带 IP/DNS/IPv6）；没有同源内置隔离浏览器，也无法在一个窗口内边聊 Gemini 网页版边用 `agy` 写代码 |

### Gulugulu Cage 的核心差异化（我们能做出什么不一样）

1. **OrbStack 式超低内存架构：「开 4 个 Google 号的内存，比 Claude-Cage 开 1 个号还小」**
   - 彻底摒弃「一个账号起一台 4GB 完整 Debian 虚拟机」的笨重做法。全机永远只运行 **1 个极简共享 Linux 微内核底座（Engine 空载仅 ~200MB）**，Chromium 与 `agy` 二进制代码在物理内存中所有账号共享同一份只读内存页。
   - 每个 Google 账号本质上是底座内的一个 **Linux 全维度 Namespace 硬隔离容器笼子**（`Network` + `Mount` + `UTS` + `PID` + `IPC` + `cgroup v2`）：
     - **单账号总内存仅 ~0.8 – 1.1 GB**（相比 Claude-Cage 的 ~4GB **直降 75%**）；
     - **4 个国家 Google 账号同时在线总内存仅 ~2.2 – 3.0 GB**；
     - 切换或新开账号无需等待 Linux 内核开机，**0.1 秒瞬开/瞬切**；后台闲置笼子支持 `cgroup freeze` 一键冷冻休眠。
2. **专为「Google 账号防改区（Anti-Location-Drift）」定制的六维锁区护盾 + 跨区防呆熔断**
   - **独立 `Network Namespace` + 零直连 Kill Switch**：底座本身不挂系统默认 NAT 网卡；每个账号笼子拥有专属 `netns` 与唯一虚拟网卡 `tun0`（以及互不冲突的独立 `127.0.0.1`），强制绑死该账号的代理隧道，断连即断网，物理杜绝回退宿主机英国真实宽带 IP；
   - **远端代理 DNS**：斩断本地运营商 DNS 的 EDNS Client Subnet 地理位置上报；
   - **封堵 QUIC (UDP 443) 与 IPv6 旁路**：针对 Google 服务重度使用 QUIC/IPv6 的特性，阻断一切非代理 UDP/IPv6 逃逸；
   - **物理隔绝 Wi-Fi 定位**：微虚拟机无无线硬件，彻底隔绝 macOS `CoreLocation` 周边英国 Wi-Fi BSSID 扫描，并在浏览器策略层全局封禁 HTML5 Geolocation；
   - **每笼独立时区/语言/机器 ID（`Mount & UTS Namespace`）**：通过 `mntns` 为印度笼子独立挂载 `/etc/localtime -> Asia/Kolkata`（+ `en-IN`），为美区笼子独立挂载 `America/Los_Angeles`（+ `en-US`），各自拥有持久化随机 `/etc/machine-id`；
   - **启动前国家一致性熔断**：若「🇮🇳 印度笼子」误填了英国或美国代理，启动预检直接红灯熔断拦截，绝不放行脏流量。
3. **「Gemini 网页版 + Antigravity CLI (`agy`)」双一等公民同源工作台**
   - 基于 Apple 原生 **`VZVirtualMachineView`（Virtio-GPU 硬件加速）** 直接渲染笼内 Chromium：支持 **Retina 高清动态分辨率、60fps 滚动、Mac 原生 `Cmd+C/V/T/W` 键位映射、流畅中文输入与双向剪贴板**；左侧切换账号时通过 `vsock` 毫秒级切换对应笼子的隔离显示工作区，无需多份显存开销。
   - 在笼内终端首次运行 `agy` 发起的 Google OAuth 链接，自动在同笼已登录好 Google 号的 Chromium 新标签页弹出，1 秒完成授权，保证 **Web 与 CLI 100% 同 IP、同时区、同虚拟设备指纹**。

---

## 三、目标用户

1. **跨区 Google AI 订阅用户与「养号」刚需人群（核心画像）**
   肉身在英国、欧盟或中国国内，但持有**印度区、美区、日区、土区等特定国家/地区的 Google 账号**（如享受低价区 Google One AI Pro / Ultra 订阅、学生优惠，或解锁美区独占 Google AI 新功能）。一旦被 Google 判定常驻地异常而强制改区，不仅权益受损，且**被锁定 365 天无法改回**。
2. **同时重度依赖 Gemini 网页版与 Antigravity CLI (`agy`) 的开发者**
   日常既要在浏览器里高频刷 `gemini.google.com` / AI Studio / NotebookLM，又要在本地 Mac 代码仓库上跑 `agy` 开发项目，需要把网页与终端关进同一个绝对防漂移的环境里。
3. **16GB / 24GB 内存 MacBook 上的多 Google 账号矩阵玩家**
   手里同时养着 2～5 个不同地区或不同用途的 Google 账号，反感传统虚拟机动辄吃掉十几个 G 内存导致电脑发烫卡顿，追求极致轻量与秒级切换。

---

## 四、要解决的核心问题

| 痛点编号 | 真实痛点场景（以「肉身在英国、养印度与美区多个 Google 号」为例） | Gulugulu Cage 的根治方案 |
| :--- | :--- | :--- |
| **P1：Google 账号归属地静默漂移（被改区）** | 在宿主机直接登录或普通分流代理下，英国本地 DNS、IPv6 旁路、`Europe/London` 系统时钟、`en-GB` 语言头、甚至浏览器调用系统 Wi-Fi 定位都会持续向 Google 暴露真实位置，几周后账号被强制改区到英国。 | **六维锁区护盾**：无无线硬件微内核底座 + 每笼独立 `netns` 强制代理与远端 DNS + 禁 IPv6/QUIC 旁路 + 独立 `mntns` 锁死目标国时区（如 `Asia/Kolkata`）与语言。 |
| **P2：网页版与 `agy` CLI 双端出口分裂** | 用指纹浏览器保住了网页走印度 IP，但在 Mac 终端跑 `agy` 却走了英国网络或读到了英国宿主机环境，导致同账号「英印同时在线」触发 Google 风控警告。 | 将该账号专属的 **Chromium（Gemini 网页版）** 与 **`agy` CLI 终端** 锁在**同一个 Namespace 笼子**内，100% 共享同一出口 IP、同一时区与同一虚拟机器指纹。 |
| **P3：传统多虚拟机方案吃爆 Mac 内存** | 类似 `Claude-Cage` 跑完整 Debian VM 单开就要 ~4GB 内存，想同时挂着印度号和美区号直接干掉 8GB+ 内存，风扇狂转。 | **单共享微内核底座 + 多 Namespace 容器笼子 + Virtio 内存气球 + `cgroup` 后台冷冻**：内核与程序二进制只占一份物理内存，开 4 个账号总内存仅 ~2.5GB。 |
| **P4：手滑配错节点或代理掉线瞬间「裸奔」** | 手工切代理时不小心选错英国/美国节点打开了印度号，或者代理软件崩溃回退本地直连，一秒破功。 | **启动前出口国家熔断校验**（国家不符直接拦截启动）+ **架构级无默认网关 Kill Switch**（代理断连立即断网，物理无直连通路）。 |

---

## 五、核心功能规划

### 5.1 第一版必须有的功能（v1.0 MVP — Must Have）

#### 模块 1：超轻量共享底座与多 Google 账号 Namespace 笼子管理
- **首次引导（Onboarding）与极简 Engine 镜像部署**：
  - 首次打开提示一键自动下载（或离线导入）极简定制 `linux_arm64` 引擎镜像（`zstd` 压缩包控制在 **~350MB – 450MB**，移除臃肿桌面与无用 `systemd` 服务，预装 Chromium、`agy` CLI、Node.js、Git、Python、中文字体与输入法、`gulugulu-engined`）。
  - App 启动后按需静默拉起唯一的共享微内核底座（空载内存 < 250MB，配合 Virtio Memory Balloon 动态伸缩）。
- **国家/地区养号模板与秒级新建笼子**：
  - 新建 Cage 时选择**目标锁区国家**（内置 🇮🇳 印度、🇺🇸 美国、🇯🇵 日本、🇸🇬 新加坡、🇹🇷 土耳其、🇹🇼 台湾等模板，自动匹配标准 IANA 时区如 `Asia/Kolkata` 与语言 `en-IN`）。
  - 毫秒级初始化该账号专属的隔离数据卷（独立 `/home/cage`、独立 Chromium Profile、独立 `~/.gemini/antigravity-cli`、独立随机持久化 `/etc/machine-id` 与主机名），**0.1 秒瞬时拉起**。
- **多开并发与后台冷冻休眠**：
  - 支持多个不同国家的 Google 账号笼子同时在线运行、侧边栏毫秒级切换；
  - 支持对暂不查看网页的后台笼子一键 **「冷冻休眠（Freeze）」** 或释放浏览器进程，将闲置内存压至最低。

#### 模块 2：每笼独立 `netns` 零泄漏网关与「锁区熔断器」
- **单 Cage 独立代理绑定**：每个笼子独立配置 `SOCKS5` 或 `HTTP/HTTPS` 上游代理（支持账密认证、保存代理库与一键测速）。
- **基于 `Network Namespace` 的架构级 Kill Switch**：
  - 共享底座 Root 环境**不配置任何公网默认路由与系统 NAT 网卡**（默认完全断网）。
  - 每个账号笼子运行在独立的 `netns-<cage_id>` 内，拥有独立的 `127.0.0.1` 回环网卡（多账号同时 OAuth 回调绝不串端口）与唯一虚拟 TUN 网卡，经由宿主机用户态代理引擎强制接管全部 TCP/UDP 与远端 DNS。
  - 默认封堵 IPv6 旁路、非代理 WebRTC UDP 探测，并在上游代理不支持 UDP 时自动优雅禁用 QUIC（回退标准 HTTPS TCP 443），且全程透明转发**不篡改原生 TLS 指纹**。
- **启动前「锁区一致性强校验」（Pre-flight Region Guard）**：
  - 每次激活笼子前，先通过其绑定代理实测出口 IP 归属国。若目标锁区设为 **「🇮🇳 印度」** 但代理出口实测为 **「🇬🇧 英国」或「🇺🇸 美国」**（或代理不通），**立即红色警报熔断拦截**，绝不拉起该笼子的浏览器与 CLI 网络。

#### 模块 3：双核心 All-in-One 一体化原生工作台（Unified Workbench）
顶部支持一键秒切 **`[🌐 Gemini 网页全屏]`**、**`[⚡️ 网页 + agy 分屏]`**、**`[💻 纯代码开发]`** 三种工作姿态：
- **一等公民 A：60fps 高清隔离浏览器（面向 Gemini 网页版 & 日常养号）**
  - 利用单一共享 `VZVirtualMachineView`（Virtio-GPU 硬件加速 + 动态 Retina 分辨率自适应）承载极简 Wayland 合成器；每个笼子的隔离 Chromium 绘制在独立隔离的显示工作区上，左侧切账号时通过 `vsock` 在 **< 100ms 内瞬切画面**，既拥有原生 60fps 丝滑体验，又不用为多个账号分配多份显卡帧缓冲内存。
  - **开箱预置书签与防改区策略**：预置 `Gemini`、`Google AI Studio`、`账号归属地核查 (policies.google.com/terms)`、`IP/DNS 泄漏自检`；策略级默认封禁 HTML5 Geolocation；映射 Mac `Cmd+C/V/X/A/T/W/R/L` 快捷键；支持中文输入法、双向剪贴板以及与宿主机文件上传/下载中转互通。
- **一等公民 B：原生终端 + 代码编辑器 + 项目文件树（面向 Antigravity CLI `agy`）**
  - **内置多标签原生终端（`SwiftTerm` over `vsock`）**：直连对应账号 Namespace 笼子内的 PTY（所见时区、网络、`HOME` 均严格隔离）；终端内运行 `agy` 弹出的 Google OAuth URL 会**自动路由至同笼的 Chromium 新标签页打开**，直接复用已登录 Google 号一键过认证。
  - **按笼隔离的 VirtioFS 项目目录挂载**：仅将该笼子显式授权的本地项目文件夹 bind-mount 到该笼子的 `/workspace/<project>`（账号笼子 A 甚至看不到授权给笼子 B 的其他项目目录，更看不到宿主机 `~` 或 `~/.ssh`）。
  - **原生文件树与轻量代码编辑器（`CodeEditSourceEditor`）**：宿主机侧原生 120fps 读写被挂载的本地代码目录，配合 `FSEvents` 实时刷新 `agy` 的改码结果。
- **顶部锁区安全态势栏（Region Lock HUD）**
  - 实时显示当前笼子的：**锁区绿盾（`🛡️ 🇮🇳 India Locked`）、出口 IP（支持打码）、笼内时区（`Asia/Kolkata`）、Kill Switch 状态及当前引擎总内存占用**。

---

### 5.2 以后再做的演进功能（v1.1 / v2.0+ — Later / Out of Scope for v1）

1. **主流代理协议直连与订阅导入（v1.1）**：内置完整 `sing-box` 协议栈，支持直接导入 VLESS / VMess / Trojan / Shadowsocks / WireGuard / 住宅静态 ISP 代理链接或订阅，免去宿主机前置代理客户端。
2. **Google 账号归属地状态巡检与养号日历（v1.1）**：辅助记录账号活跃天数与 `policies.google.com/terms` 国家版本核查记录。
3. **Virtio 音频直通（支持 Gemini Live 实时语音对话）（v1.1）**：接入 `VZVirtioSoundDeviceConfiguration` 支持麦克风与扬声器直通。
4. **更多 AI CLI 一键启用与账号环境导入导出（v1.2）**：除首发内置的 `agy` 外，支持一键启用 Gemini CLI、Claude Code、Codex CLI；支持将养好的单个账号笼子加密打包备份迁移到另一台 Mac。
5. **外部 IDE 桥接与影子副本 Diff 审批（v2.0）**：支持外部 Antigravity IDE / VS Code 通过隔离 `vsock` 连接指定笼子，或提供文件修改 Diff 审批合并。

---

## 六、界面原型与交互布局（UI Wireframe）

```text
+----------------------------------------------------------------------------------------------------------+
| ● ● ●  Gulugulu Cage    [🛡️ 锁区正常: 🇮🇳 India (103.21.xx.xx) | 🕒 Asia/Kolkata | 引擎总内存: 1.4 GB]     |
|                         模式切换: [ 🌐 Gemini 网页全屏 ]  [ ⚡️ 网页 + agy 分屏 (当前) ]  [ 💻 纯代码开发 ] |
+----------+------------------+---------------------------------------+------------------------------------+
| 账号笼子  | 项目文件树        | 代码编辑器: [ main.py x ] [ agent.ts ] | 隔离浏览器 (Guest Chromium - 60fps) |
| (瞬切<0.1s)|                 |---------------------------------------|------------------------------------|
| [🟢 印度1]| ▼ 📁 my-ai-app   |  1 | from antigravity import Agent    | [Gemini] [AI Studio] [查账号归属地] |
| 🇮🇳 IN-Pro|   ▼ 📁 src       |  2 |                                  | 🔒 https://gemini.google.com/app   |
| ~520 MB  |     📄 main.py   |  3 | def run_workflow():              |------------------------------------|
|          |     📄 agent.ts  |  4 |     # agy CLI 正在实时修改此文件   |  ✦ Gemini                          |
| [🟢 美区1]|   📄 README.md   |  5 |     pass                         |                                    |
| 🇺🇸 US-AI |                  |                                       |  你好！我已经分析了你上传的架构图，  |
| ~480 MB  |                  +---------------------------------------+  建议按以下三步优化你的模块...      |
|          |                  | 原生终端: [ ✦ agy (Tab 1) ] [ bash + ] |                                    |
| [❄️ 日区备]|                  |---------------------------------------|  +------------------------------+  |
| 🇯🇵 已冷冻|                  | in-cage:/workspace/my-ai-app$ agy     |  | 问问 Gemini...         [上传] |  |
| 0 MB 占用 |                  | ╭───────────────────────────────────╮ |  +------------------------------+  |
|          |                  | │ Google Antigravity CLI (agy)      │ |  (运行于 netns-india 隔离笼内，与   |
| [ + 新建 ]| [+ 挂载本地目录]  | │ > 帮我根据右侧方案实现 main.py     │ |   左侧 agy 共享同一印度 IP 与时区)  |
| 谷歌笼子  |                  | ╰───────────────────────────────────╯ |                                    |
+----------+------------------+---------------------------------------+------------------------------------+
```

---

## 七、技术方案建议

### 7.1 技术栈与超低内存原理总览

| 层级 | 推荐技术选型 | 为什么既安全又极致省内存 |
| :--- | :--- | :--- |
| **硬件与系统基线** | **Apple Silicon (`arm64`) + macOS 14.0 Sonoma+** | 原生支持 `Virtualization.framework` 动态分辨率 Virtio-GPU、Virtio 内存气球回收与现代 SwiftUI `@Observable`。 |
| **宿主客户端与 UI** | **Swift 6 + SwiftUI（配合少量 AppKit 桥接）** | 去掉 Electron / React 套壳的几百 MB 内存税，客户端自身仅占几十 MB。 |
| **单一共享微内核底座** | **单个 `VZVirtualMachine`（裁剪版 Debian Minimal `arm64`，无臃肿后台服务）+ `VZVirtioTraditionalMemoryBalloonDeviceConfiguration`** | **全机只交 1 份内核内存税（~200MB）**；所有账号的 Chromium 与 `agy` 进程共享同一份内核 Page Cache 与二进制只读代码段；空闲内存通过气球驱动实时归还给 macOS。 |
| **多账号硬隔离容器层** | **Linux Kernel Namespaces (`netns` + `mntns` + `utsns` + `pidns` + `ipcns`) + `cgroup v2`**（由底座内轻量守护进程 `gulugulu-engined` 直接通过系统调用编排，无需塞入笨重的 Docker Daemon） | 每个 Google 账号拥有完全独立的网络栈、独立 `127.0.0.1`、独立绑定挂载的 `/etc/localtime` 时区与 `/etc/machine-id`、独立 `/home/cage` 目录；后台账号可用 `cgroup.freeze` 瞬间零开销冻结。 |
| **零泄漏每笼网络通道** | **底座无默认 NAT 网卡**；每个 `netns-<cage_id>` 内设独立 `tun0` → 经 **`vsock` 多路桥接** → 宿主机侧对应笼子的用户态代理转发器（强制远端 DNS / 禁 IPv6 / 按需禁 QUIC / 国家熔断校验） | 比挂虚拟网卡更干净：底座没有物理公网直连路由，每个 `netns` 的数据包通过专属 `vsock` 通道点对点直达宿主机上该笼子绑定的代理客户端，代理断连即丢包，0 串流、0 泄漏。 |
| **单显存多工作区浏览器渲染** | **单个 `VZVirtualMachineView` (Virtio-GPU)** + 底座极简无边框 Wayland 合成器（多 Workspace + Wayland `security-context` 客户端隔离） | 多个账号共享同一块 Virtio-GPU 扫描输出，左侧点击切换账号时经 `vsock` 在 < 100ms 内切换显示对应的隔离 Chromium 工作区，既有 60fps Retina 原生流畅度，又省去多份 GPU 帧缓冲内存。 |
| **内置终端与代码编辑器** | **`SwiftTerm`**（经 `vsock` 进入指定笼子 Namespace 的 PTY） + **`CodeEditSourceEditor`**（宿主机原生直接读写授权目录） | 纯 Swift 原生开源组件，响应极快，不引入额外 WebView 内存负担。 |

### 7.2 系统架构图（单微内核底座 + 多账号 Namespace 笼子）

```mermaid
flowchart TB
    subgraph Host["macOS Host (SwiftUI 原生客户端 - Apple Silicon, macOS 14+)"]
        UI["All-in-One 工作台 & 顶部锁区 HUD<br/>账号切换栏 | 原生文件树 & CodeEdit | SwiftTerm 终端 | VZVirtualMachineView (60fps)"]
        EngineMgr["Shared Engine Manager<br/>(管理唯一 VZVirtualMachine + Virtio Memory Balloon + Pre-flight 国家熔断)"]
        ProxyHub["Per-Cage Zero-Leak Proxy Multiplexer<br/>(每个笼子独立代理出口 / 强制远端 DNS / 禁 IPv6 / Kill Switch)"]
        HostDirs["显式授权的本地项目文件夹"]
    end

    subgraph MicroVM["Single Shared Micro-VM Engine (精简 Linux arm64 - 无默认公网 NAT, 空载 ~200MB)"]
        EngineD["gulugulu-engined (vsock 编排守护进程 & Wayland 多工作区切换器)"]

        subgraph CageIN["🇮🇳 印度账号笼子 (netns + mntns + utsns + cgroup)"]
            IN_Env["TZ=Asia/Kolkata | en-IN | 独立 machine-id | 独立 tun0 & 127.0.0.1"]
            IN_Chrome["隔离 Chromium (Gemini 网页版)"]
            IN_Agy["agy CLI (~/.gemini 独立凭证)"]
        end

        subgraph CageUS["🇺🇸 美区账号笼子 (netns + mntns + utsns + cgroup)"]
            US_Env["TZ=America/LA | en-US | 独立 machine-id | 独立 tun0 & 127.0.0.1"]
            US_Chrome["隔离 Chromium (Gemini 网页版)"]
            US_Agy["agy CLI (~/.gemini 独立凭证)"]
        end
    end

    ProxyIN(("🇮🇳 印度静态住宅代理"))
    ProxyUS(("🇺🇸 美国静态住宅代理"))

    UI --> EngineMgr
    UI <-->|"原生直接读写 + FSEvents"| HostDirs
    HostDirs <-->|"VirtioFS + 按笼子 mntns 子目录隔离挂载"| MicroVM
    UI <-->|"Virtio-GPU: 0.1s 瞬切当前激活笼子的 Chromium 画面"| EngineD
    UI <-->|"vsock: 按 cage_id 路由 PTY 终端 / 剪贴板 / 控制流"| EngineD
    EngineD --> CageIN
    EngineD --> CageUS

    CageIN ==>|"专属 vsock 隧道 A"| ProxyHub
    CageUS ==>|"专属 vsock 隧道 B"| ProxyHub
    ProxyHub ==>|"国家一致性校验通过"| ProxyIN
    ProxyHub ==>|"国家一致性校验通过"| ProxyUS
```

---

## 八、风险评估与应对方案

| 风险类别 | 具体风险描述 | 严重度 | 应对与缓解策略 |
| :--- | :--- | :--- | :--- |
| **1. 同底座内不同账号笼子之间的串号/侧信道顾虑** | 既然多个 Google 账号共享同一个 Linux 内核，会不会在一个笼子里看到另一个笼子的进程、文件、本地端口、剪贴板或网卡？ | 高（架构核心红线） | 1. **五重 Namespace 严密隔离**：启用 `CLONE_NEWNET`（网卡与 `127.0.0.1` 完全独立）、`CLONE_NEWNS`（文件系统与 `/etc/localtime`、`/etc/machine-id` 独立）、`CLONE_NEWPID`（看不见其他笼子进程）、`CLONE_NEWUTS`、`CLONE_NEWIPC`；<br>2. **剪贴板与显示隔离**：Wayland 开启客户端安全上下文隔离，宿主机剪贴板仅与**当前前台激活的笼子**同步，绝不跨笼广播；<br>3. 编写自动化隔离红线测试脚本，验证笼子 A 绝无法探测到笼子 B 的任何存在。 |
| **2. 代理 IP 本身质量与手机端混登导致的改区风险** | 软件能 100% 锁死 Mac 端环境，但若用户使用了被 Google 标记的高危万人骑机房 IP，或同时在英国日常手机 App（开着 GPS 定位的 Gmail/YouTube）混登该印度号，仍会被手机信号拖回英国。 | 高 | 1. 启动前预检除了做「出口国家熔断」，同时提示 IP 的 ASN 类型（建议住宅/ISP 代理）；<br>2. 新手引导明确列出「养号防改区三不要」（不要在未隔离手机 App 混登、不要频繁换国家节点、不要用劣质万人骑机房节点）。 |
| **3. 虚拟机内 Chromium 中文输入法与 Mac 快捷键手感** | `VZVirtualMachineView` 直接渲染 Linux 画面虽然有 60fps 高清体验，但需处理好 Mac `Cmd` 键习惯与中文输入体验。 | 中 | 1. 镜像内预置 Wayland / Chromium 键位映射，将 Mac 的 `Cmd+C/V/X/A/T/W/R/L` 映射为标准浏览器快捷键；<br>2. 预装调优好的 `fcitx5-pinyin` 中文输入法，并配好 `vsock` 宿主机双向文本剪贴板无感同步。 |
| **4. macOS Virtualization 权限签名与首次引擎包下载** | `Virtualization.framework` 需要 `com.apple.security.virtualization` Entitlement；首次需下载 ~350-450MB 引擎镜像包。 | 低～中 | 1. 构建脚本内置本地 Ad-hoc `codesign --entitlements`，开源编译零门槛；正式 `.dmg` 走 Developer ID 签名公证；<br>2. 全机仅需下载一次极简引擎包（比传统完整 Debian VM 小一半），支持镜像加速源与离线手动导入。 |
