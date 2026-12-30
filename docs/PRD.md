# Gulugulu Cage 产品需求文档（PRD）

- **文档版本**：v1.3（双核混合架构定稿：「Electron 原生渲染工作台（`WebContentsView`）+ Swift 超轻无头 Linux 微内核底座（`Virtualization.framework` + 多 `netns` 容器）」）
- **产品名称**：Gulugulu Cage（咕噜咕噜笼子）
- **产品形态**：开源 macOS 原生桌面软件（All-in-One Google 账号锁区养号与 AI 开发隔离工作台）
- **开源协议**：MIT（沿用仓库现有 `LICENSE`）
- **硬件与系统要求**：仅支持 Apple Silicon（M1 及以上，`arm64`），最低支持 **macOS 14.0 Sonoma**

---

## 一、产品定位（一句话定义）

**Gulugulu Cage** 是一款专为 Apple Silicon Mac 打造的超轻量开源 **Google 账号锁区养号与 AI 开发一体化工作台**：创新采用**「Electron 原生 `WebContentsView` 工作台（120fps Metal GPU 加速 + macOS 原生输入法）+ Swift 单共享无头 Linux 微内核底座（`Virtualization.framework` + 多账号 Linux Namespace 容器级硬隔离）」**双核混合架构，在兼具原生丝滑浏览体验与将多开内存比传统多虚拟机方案砍掉 **70%+** 的同时，为每个 Google 账号提供 **Web 与 CLI 100% 同源的宿主机统一代理网关（零直连回退 Kill Switch + 远端 DNS）+ 全套目标国环境特征锁定（时区/语言/禁硬件定位/禁 WebRTC & QUIC & DoH）**，并在单一窗口内无缝集成 **120fps 锁区隔离浏览器（畅用 Gemini 网页版）** 与 **终端（`xterm.js`）+ 代码编辑器（`Monaco Editor`）+ 项目文件树（畅用 Antigravity CLI `agy`）**，彻底防止跨区 Google 账号（如肉身在英国/国内，养印度/美国/日本号）发生归属地漂移（被强制改区）。

---

## 二、竞品调研与差异化分析

围绕「在 Mac 上长期稳定养多个不同国家的 Google 账号（防改区/防漂移），同时高频使用 **Gemini 网页版** 与 **Antigravity CLI (`agy`)**，既要 120fps 原生丝滑手感，又不把 Mac 内存吃爆」这一核心诉求，市面上现有软件对比如下：

| 类别 / 代表软件 | 核心做法 | 优点 | 缺点与痛点（为什么不满足我们的场景） |
| :--- | :--- | :--- | :--- |
| **1. 跨平台多 VM 工作台**<br>代表：`Lee-xeo/Claude-Cage` | Electron + 原生 `WebContentsView` + React 工作台 + Go 捆绑 Lima 为每个环境起完整 Debian 13 虚拟机 | - 验证了「Electron 原生 `WebContentsView`（120fps Metal 加速 + Mac 原生输入法）+ 虚拟机隔离 CLI + 一体化终端/编辑器/浏览器」的极高实用性与丝滑手感 | - **内存占用巨大（实测单开 ~4GB）**：每个环境拉起笨重的 Lima 完整 Debian 13 虚拟机；若同时养 3～4 个账号起多个 VM 就要吃掉 12～16GB 内存，普通 Mac 根本扛不住<br>- **无单微内核多账号 `netns` 共享底座**，切换与多开成本极高<br>- **专为 Claude 设计，未覆盖 Google 严苛的改区信号**（如 QUIC/UDP 443 旁路、EDNS 地理位置泄漏、HTML5 Geolocation 永久封禁、CDP IANA 时区/语言精细锁定与启动前国家一致性熔断） |
| **2. 商业指纹浏览器**<br>代表：AdsPower、MoreLogin、比特浏览器 | 魔改 Chromium 内核隔离浏览器指纹，单窗口绑代理 | - 网页端防关联与养号成熟，宿主机原生渲染流畅，内存可控 | - **致命短板：只能跑网页，跑不了 `agy` CLI！** 一旦在指纹浏览器（印度 IP）刷 Gemini 网页版，同时在 Mac 终端（英国环境）跑 `agy` 登录同一个 Google 号，同账号瞬间出现「印度网页 + 英国 CLI」跨洲分身，加速触发 Google 风控与改区<br>- 闭源商业 SaaS，多环境按月按席位收费 |
| **3. 安全策略型 AI 沙盒**<br>代表：`hackyguru/clawcage`、`enclave` (`sandbox-exec`) | - `clawcage`：Tauri + 无状态 VM + MITM 流量解密<br>- `enclave`：macOS Seatbelt 目录限制 | - 防止 AI 误删宿主机文件或偷读本地隐私目录 | - **不解决 Google 养号锁区**：`clawcage` 默认重启清空磁盘（留不住养号 Cookie），且 MITM 篡改 TLS 指纹极易触发 Google 验证码；`sandbox-exec` 共享宿主机英国时区、语言与系统 DNS，毫无锁区能力 |
| **4. 通用 Mac 虚拟化底座**<br>代表：OrbStack、Lima、UTM | 提供高性能 Linux 虚拟机或容器引擎 | - OrbStack 证明了「单轻量 VM 底座跑多隔离容器」在 Mac 上能做到极致低内存与秒开 | - **零防风控与养号开箱能力**：默认走宿主机 NAT 网络（宿主机代理一抖即暴露英国真实宽带 IP/DNS/IPv6）；没有同源内置锁区浏览器，也无法在一个窗口内边聊 Gemini 网页版边用 `agy` 写代码 |

### Gulugulu Cage 的核心差异化（v1.3 双核混合架构壁垒）

1. **取长补短的双核混合架构：同等 120fps 原生丝滑 + 原生输入法，多开内存比 `Claude-Cage` 省 70%+**
   - **宿主机层享极致交互**：桌面工作台采用 **Electron + 原生 `WebContentsView`**，直接调用 Apple Silicon **Metal GPU 硬件加速（120fps）**，天然支持 **macOS 原生输入法（系统拼音/微信/搜狗）**、原生快捷键与高清字体渲染，彻底消除 Linux VM 内 2D Virtio-GPU 软渲染与 `fcitx5` 的体验天花板；所有账号笼子共享同一套 Electron Browser/GPU 主进程，仅按 `persist:cage-<id>` 隔离会话与渲染视图。
   - **底座层守住超低内存护城河**：彻底摒弃 `Claude-Cage`「一个账号起一台 4GB Lima 完整 Debian VM」的笨重做法。全机永远只运行 **1 个自研 Swift 守护进程（`gulugulu-engine-host`）管理的超轻无头 Linux 微内核底座（空载常驻物理内存仅 ~200–230MB）**；剥离全部 Linux GUI/浏览器/字体包后，纯底座镜像仅 ~87MB、预装官方 `agy` CLI + Node LTS + Python 3 + Git 后的完整分发包仅 **~230MB（`zstd`）**，冷启动 **< 1 秒**。
   - 每个 Google 账号的 CLI 与代码环境是底座内的一个 **Linux 五重 Namespace 硬隔离容器笼子**（`netns` + `mntns` + `utsns` + `pidns` + `ipcns` + `cgroup v2`），`agy` / Node / Python 二进制在物理内存中共享同一份只读内存页：
     - **单账号全功能在线总内存仅 ~0.8 – 1.0 GB**（相比 `Claude-Cage` 的 ~4GB **直降 75%**）；
     - **4 个国家 Google 账号同时在线总内存仅 ~1.9 – 2.6 GB**（比 `Claude-Cage` 单开 1 个账号还省内存，多开综合省 **70%+**）；
     - 切换或新开账号无需等待 VM 开机，**0.1 秒瞬开/瞬切**；后台闲置笼子支持 `cgroup.freeze` 一键冷冻 + `WebContentsView` 视图休眠卸载。
2. **专为「Google 账号防改区（Anti-Location-Drift）」定制的 Web + CLI 100% 同源六维锁区护盾 + 跨区防呆熔断**
   - **宿主机统一代理网关（`CageProxyMultiplexer`）双端强制同源 + 物理级 Kill Switch**：
     - 每个账号笼子在宿主机侧拥有专属本地代理网关端口（无任何直连回退代码分支，上游代理断连即物理断网）；
     - 该笼原生浏览器 `WebContentsView` 通过 `session.setProxy()` 强制绑死到该本地代理网关端口；
     - 无头微内核底座零默认 NAT 网卡，该笼 Linux `netns` 内的 `agy` CLI 经唯一虚拟网卡 `tun0` + `hev-socks5-tunnel` + 专属 `vsock` 通道接入**同一个 `CageProxyMultiplexer` 实例**，保证 **Gemini 网页版与 `agy` CLI 100% 共用同一上游代理出口 IP**；
   - **100% 远端代理 DNS、域名透传与禁内置 DoH**：所有 DNS 解析统一经代理隧道走目标国远端 TCP DNS，禁用 Chromium 内置不可控 DoH，斩断本地运营商 EDNS Client Subnet 地理位置泄漏；宿主机 `CageProxyMultiplexer` 采用 4 分片非阻塞 `kqueue` 转发引擎并内置**按笼隔离的 DNS 响应反查域名缓存**，自动将 Guest `tun0` 经 DNS 解析后的 IP 连接还原为 `ATYP=0x03` 域名形式透传上游代理，完整兼容屏蔽纯 IP 直连的商用住宅/ISP 代理；
   - **封堵 QUIC (`UDP:443`)、IPv6 与 WebRTC 非代理 UDP 旁路**：浏览器层强制禁用 QUIC 并锁定 WebRTC `disable_non_proxied_udp`，底座层 `ipv6.disable=1` + 每笼 `nftables` 瞬时阻断非代理 UDP；
   - **彻底隔绝硬件定位信号**：`WebContentsView` 通过 `setPermissionRequestHandler` 全局永久拒绝 `geolocation`（绝不触碰 macOS `CoreLocation` 周边 Wi-Fi BSSID 扫描），无头 Linux VM 物理无无线网卡；
   - **双端精准对齐的目标国时区与语言锁（无常驻 CDP 主世界 Preload + `Mount & UTS Namespace`）**：`WebContentsView` 采用**零常驻 CDP `debugger.attach()` 的全帧主世界 Preload 锁**（彻底规避 Google BotGuard `/v3/signin/rejected`）与路径级 UA 精准分流（`myaccount` / `Gemini` / OAuth v3 全程纯净现代 Chrome UA），锁死如 `Asia/Kolkata` + `en-IN` 与 `Accept-Language`；Linux 笼内通过 `mntns` 独立挂载同源 `/etc/localtime`、`LANG` 与持久化随机 `/etc/machine-id`；
   - **启动前国家一致性熔断（Pre-flight Region Guard）**：若「🇮🇳 印度笼子」误配了英国或美国代理，启动预检直接红灯熔断拦截，绝不放行半个字节脏流量。
3. **「Gemini 网页版 + Antigravity CLI (`agy`)」同笼 OAuth 一体化工作台**
   - 笼内 `agy` CLI 在 `xterm.js` 终端发起 Google OAuth 登录时，通过 `vsock` + Unix Domain Socket 通知 Electron 自动在**同一笼子的 `WebContentsView` 中弹出新标签页**，直接复用已登录的该国 Google 账号完成授权，并将 OAuth 回调安全桥接回该笼 `netns` 的独立 `127.0.0.1` 端口，全程零跨区风险。

---

## 三、目标用户

1. **跨区 Google AI 订阅用户与「养号」刚需人群（核心画像）**
   肉身在英国、欧盟或中国国内，但持有**印度区、美区、日区、土区等特定国家/地区的 Google 账号**（如享受低价区 Google One AI Pro / Ultra 订阅、学生优惠，或解锁美区独占 Google AI 新功能）。一旦被 Google 判定常驻地异常而强制改区，不仅权益受损，且**被锁定 365 天无法改回**。
2. **同时重度依赖 Gemini 网页版与 Antigravity CLI (`agy`) 的开发者**
   日常既要在浏览器里以 120fps 原生丝滑体验与 Mac 原生中文输入法高频刷 `gemini.google.com` / AI Studio / NotebookLM，又要在本地 Mac 代码仓库上跑 `agy` 开发项目，需要把网页与终端关进同一个绝对防漂移的环境里。
3. **16GB / 24GB 内存 MacBook 上的多 Google 账号矩阵玩家**
   手里同时养着 2～5 个不同地区或不同用途的 Google 账号，反感 `Claude-Cage` / 传统虚拟机方案动辄吃掉十几个 G 内存导致电脑发烫卡顿，追求极致轻量、高颜值原生 UI 与秒级切换。

---

## 四、要解决的核心问题

| 痛点编号 | 真实痛点场景（以「肉身在英国、养印度与美区多个 Google 号」为例） | Gulugulu Cage (v1.3) 的根治方案 |
| :--- | :--- | :--- |
| **P1：Google 账号归属地静默漂移（被改区）** | 在宿主机直接登录或普通分流代理下，英国本地 DNS、IPv6/QUIC 旁路、`Europe/London` 系统时钟、`en-GB` 语言头、甚至网页请求系统 Wi-Fi 定位都会持续向 Google 暴露真实位置，几周后账号被强制改区到英国。 | **双端六维锁区护盾**：`persist:cage-<id>` 隔离分区 + 宿主机统一代理网关强制远端 DNS + 禁 IPv6/QUIC/WebRTC/DoH + 永久封禁 Geolocation + CDP 与 Linux `mntns` 同步锁死目标国 IANA 时区（如 `Asia/Kolkata`）与语言（`en-IN`）。 |
| **P2：网页版与 `agy` CLI 双端出口分裂** | 用指纹浏览器保住了网页走印度 IP，但在 Mac 终端跑 `agy` 却走了英国网络或读到了英国宿主机环境，导致同账号「英印同时在线」触发 Google 风控警告。 | 同账号的 **原生 `WebContentsView`（Gemini 网页版）** 与 **无头微内核 `netns` 笼内的 `agy` CLI** 强制共挂宿主机侧**同一个 `CageProxyMultiplexer` 代理网关实例**，100% 共享同一出口 IP、同一远端 DNS 与同一目标国时区/语言。 |
| **P3：多开完整 VM 吃爆内存 vs Linux VM 跑浏览器手感妥协** | `Claude-Cage` 每个账号起 4GB Lima VM 导致多开内存爆炸；而把 Chromium 塞进 Linux VM 走 2D Virtio-GPU 软渲染 + `fcitx5` 又无法媲美 macOS 120fps 滚动与原生输入法词库手感。 | **v1.3 双核混合架构**：浏览器上移至宿主机 `WebContentsView` 享受 120fps Metal 加速与 Mac 原生输入法；Linux 底座瘦身为 **~230MB（预装 `agy`+开发工具链）纯无头微内核（空载常驻 ~200–230MB）** 专司多笼 `netns` CLI 隔离，4 账号同时在线总内存仅 **~1.9 – 2.6GB**。 |
| **P4：手滑配错节点或代理掉线瞬间「裸奔」** | 手工切代理时不小心选错英国/美国节点打开了印度号，或者代理软件崩溃回退本地直连，一秒破功。 | **启动前出口国家熔断校验**（国家不符直接红灯拦截）+ **零直连回退网关 Kill Switch**（`CageProxyMultiplexer` 无直连代码路径、底座无默认 NAT 网卡，代理断连立即 100% 断网）。 |

---

## 五、核心功能规划

### 5.1 第一版必须有的功能（v1.0 MVP — Must Have）

#### 模块 1：超轻量无头共享微内核底座与多 Google 账号笼子管理
- **首次引导（Onboarding）与零依赖轻量化无头 Engine 镜像部署**：
  - 面向零命令行/零虚拟机经验的新手：软件内嵌 Swift `gulugulu-engine-host` 并直接调用 macOS 14+ 原生 `Virtualization.framework`，**无需安装 Docker、Xcode 或任何外部运行环境**。
  - 首次打开检测到本地尚未部署底座时，弹出新手引导向导一键自动下载（支持断点续传、`SHA-256` 强校验与离线包导入）极简无头 `linux_arm64` 引擎镜像：底座彻底剥离 `sway`、`seatd`、`chromium`、`fcitx5`、`fonts-noto-cjk` 等全部图形与输入法包，仅保留 Linux 6.12 `arm64-16k` 内核、`gulugulu-engined`、`hev-socks5-tunnel`、`nftables` 以及预装开箱即用的官方 `agy` CLI、Node.js LTS、Python 3、Git（完整预装工具链 `zstd` 压缩包仅 **~230MB**，比传统多 GB VM 镜像小 90%+）；就绪后：若为首次安装新用户（本地 `0` 个笼子），直接衔接集成「一键扫描 Clash/Stash/Surge 客户端 + 机场订阅节点池 + 2 跳混搭链式代理」的首笼创建步骤并展示「Google 账号防改区三原则」提示卡；若为已有持久化笼子的老用户跨版本升级安全引擎（如 `v0.2.0 → v0.2.2+`），则在引擎升级启动就绪后自动退出向导并无损恢复原有笼子返回主工作台。
  - 由常驻守护进程 **`gulugulu-engine-host`**（基于 Swift `GuluguluCore` + `Virtualization.framework`）静默拉起唯一的共享无头微内核底座（冷启动 **< 1 秒**，空载物理内存稳定压在 **~200MB**，配合 Virtio Memory Balloon 实时动态伸缩），通过本地 Unix Domain Socket（JSON-RPC + PTY 流）向 Electron 主进程提供服务。
- **节点优先自动识区、任意自定义地区与秒级新建笼子**：
  - 新建/编辑笼子采用「先填名称与节点 → 一键检测自动匹配出口国、精确城市 IANA 时区与语言 Locale」流程：除内置 🇮🇳 印度、🇺🇸 美国、🇯🇵 日本、🇸🇬 新加坡、🇹🇷 土耳其、🇹🇼 台湾、🇬🇧 英国、🇰🇷 韩国、🇩🇪 德国 9 国模板外，支持任意 ISO-2 国家自动生成国旗/时区/Locale 与 `+ 自定义地区`。
  - 毫秒级初始化宿主机侧独立持久化浏览器分区 `session.fromPartition('persist:cage-<id>')`、独立持久化浏览器指纹种子（`fingerprintSeed`）与底座内专属隔离数据卷（独立 `/home/cage`、独立 `~/.gemini/antigravity-cli`、独立随机持久化 `/etc/machine-id` 与主机名），**0.1 秒瞬时拉起**。
- **多开并发与后台冷冻休眠**：
  - 支持多个不同国家的 Google 账号笼子同时在线运行、左侧边栏毫秒级无感切换；
  - 支持对暂不活跃的后台笼子一键 **「冷冻休眠（Freeze）」**（宿主机休眠/回收该笼后台 `WebContentsView` 渲染视图 + 底座内执行 `cgroup.freeze` 冻结容器进程），将闲置内存与 CPU 压至近乎为零。

#### 模块 2：宿主机统一代理网关（`CageProxyMultiplexer`）与「锁区熔断器」
- **单 Cage 独立代理绑定（支持单节点与 2 跳链式代理）**：每个笼子支持独立配置 **单节点**（`SOCKS5` / `HTTP`）或 **2 跳链式代理（中转代理 → 最终住宅/ISP 出口）**，双跳密码均独立加密托管于 macOS Keychain（磁盘 0 明文），支持一键测速、自动识区与精确城市时区匹配。
- **Web + CLI 同源的架构级物理 Kill Switch**：
  - 宿主机 `CageProxyMultiplexer` 为每个激活笼子同时提供两条同源入口：**宿主机回环专属本地代理网关端口**（供该笼 Electron `WebContentsView` 通过 `session.setProxy()` 强制绑定）与 **专属 `vsock` 代理通道**（供无头底座内该笼 `netns-<cage_id>` 的唯一虚拟网卡 `tun0` + `hev-socks5-tunnel` 接入），二者 100% 汇聚至同一上游代理隧道。
  - **零直连回退保障**：`CageProxyMultiplexer` 内部无任何直连回退分支，`session.setProxy()` 不配置 `DIRECT` 兜底，无头底座 Root 环境**不挂载任何默认 NAT 网卡**并锁定 `net.vsock.ns_mode=local`。一旦上游代理断连或主动触发 Kill Switch，该笼网页端与 CLI 端瞬间 100% 物理断网，绝不回退宿主机真实宽带 IP。
  - 全链路强制代理 TCP 远端 DNS 解析（通吃不支持 UDP 的静态住宅 HTTP/SOCKS5 代理），默认封堵 IPv6、QUIC（`UDP:443`）、非代理 WebRTC UDP 探测与浏览器内置 DoH，且全程透明转发**不篡改原生 TLS 指纹**。
- **启动前「锁区一致性强校验」（Pre-flight Region Guard）**：
  - 每次激活笼子前，先通过其绑定代理实测出口 IP 归属国、延迟与 ASN。若目标锁区设为 **「🇮🇳 印度」** 但代理出口实测为 **「🇬🇧 英国」或「🇺🇸 美国」**（或代理不通），**立即红色警报熔断拦截**，绝不加载该笼的 `WebContentsView` 网页会话与 CLI 网络。

#### 模块 3：双核心 All-in-One 一体化原生工作台（Unified Workbench）
顶部支持一键秒切 **`[🌐 Gemini 网页全屏]`**、**`[⚡️ 网页 + agy 分屏]`**、**`[💻 纯代码开发]`** 三种工作姿态：
- **一等公民 A：120fps 原生锁区隔离浏览器（Electron `WebContentsView`，面向 Gemini 网页版 & 日常养号）**
  - 直接在 macOS 宿主机通过原生 `WebContentsView` + Apple Silicon **Metal GPU 硬件加速（120fps）** 渲染多标签页浏览器：天然具备 **macOS 原生输入法（系统拼音 / 微信输入法 / 搜狗输入法）** 零延迟打字体验、原生 `Cmd+C/V/X/A/T/W/R/L` 快捷键、原生剪贴板、直接拖拽/选择文件上传下载以及 Retina 高清字体渲染。
  - **防 Google 归属地漂移全套会话锁**：
    - 独立持久化 `session.fromPartition('persist:cage-<id>')`（Cookie、LocalStorage、IndexedDB、Cache、HSTS 与登录态跨笼 100% 物理隔离）；
    - 会话级 `session.setProxy()` 强绑本笼本地网关端口 + 禁用 QUIC 与内置 DoH + 锁定 WebRTC `disable_non_proxied_udp`；
    - **无常驻 CDP 全帧主世界 Preload 时区/全量 Locale 与按笼独立硬件指纹锁**：通过 `ses.registerPreloadScript({ type: 'frame' })` 在主帧、子帧与 Web Worker 中锁死目标国 IANA 时区（`Intl.DateTimeFormat` + DST 精确 `Date.prototype.*`）、全部 8+ 个 `Intl.*` / `toLocale*` 语言 API（含空数组 `[]` 绕过封堵）与 `Accept-Language`，彻底避免常驻 `wc.debugger.attach()` 触发 Google BotGuard `/v3/signin/rejected`；结合 `accounts.google.com` 路径级 UA 精准分流确保登录与 OAuth v3 / `myaccount` / `Gemini` 全链路零拦截；基于每笼持久化 `fingerprintSeed` 对 **Canvas 2D、WebGL 与 AudioContext** 施加肉眼/人耳不可感知的确定性微扰（同笼跨重启 100% 恒定、多笼 100% 互异防关联）；`setPermissionRequestHandler` 全局永久拒绝 `geolocation`；
    - **Passkey 能力优雅降级与锁区临时 Chrome 通行密钥助手（防挂起 + 零直连应急通道）**：针对开源/非 Apple 私有白名单签名的 Electron `WebContentsView` 无 macOS 原生浏览器系统通行密钥（Passkey / WebAuthn 平台认证器）UI 权限导致 `navigator.credentials.get({ publicKey })` 易无限挂起的问题，采用双层安全闭环：
      1. **层 1 能力优雅降级防卡死（BotGuard 隐身零破坏）**：在主世界 Preload 中保持 `Function.prototype.toString` 原生 `[native code]` 签名伪装与零全局变量暴露，将 `PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()`、`isConditionalMediationAvailable()` 及 `getClientCapabilities()` 中的平台/跨设备通行密钥能力显式声明为 `false`，并仅对含 `publicKey` 的 `navigator.credentials.get/create` 请求立即返回标准 `DOMException(..., 'NotAllowedError')`（绝不干扰密码或非 `publicKey` 凭证），引导 Google 登录页秒级优雅回退至密码 / TOTP 2FA 验证流；
      2. **层 2 锁区临时 Chrome 通行密钥助手与登录后一键同步 Cookie 回当前笼（Fail-Closed 零泄漏、中间态 URL 自动净化防 400、登录期零 CDP 干扰、退出自动焚毁）**：对仅绑定 Passkey 的 Google 账号，在命中通行密钥挑战页或捕获 `publicKey` 挑战时于地址栏下方展示克制单行提示条（同步下移 `WebContentsView` 视口坐标零遮挡），提供一键拉起本机受支持 Chromium 系浏览器（Chrome / Canary / Brave / Edge，未安装时明确提示且**严禁回退不支持命令行独立 SOCKS5 锁区的 Safari 或宿主机直连**）；主进程为每个标签页实时记录进入 Google 会话中间态挑战/授权页前的干净 `https://` 入口 `lastCleanEntryUrl`（如原始 `/o/oauth2/auth?...` 或 `gemini.google.com/app`），当在 `accounts.google.com` 中间态页（含 `/signin/challenge/`、`/signin/oauth/.../consent` 或 `TL`/`part`/`dsh`/`rapt`/`flowName` 等绑定原 Electron `__Host-GAPS` 的一次性状态参数）点击「在锁区 Chrome 打开当前页」时自动净化回退至 `lastCleanEntryUrl`（无历史干净入口时降级至干净 `ServiceLogin`），彻底杜绝新 Chrome 续接旧会话令牌触发 `400 Bad Request`；启动前强制校验当前笼 `preflightStatus === 'passed'`、`!hibernated`、`!killSwitchEngaged`、有效 `localProxyPort` 及 `https://` 协议白名单，在 `127.0.0.1` 分配空闲受控调试端口 `debugPort`（仅注入 `--remote-debugging-port=<debugPort>` 与 `--remote-debugging-address=127.0.0.1`，**严禁 `--enable-automation`，不传 `--password-store` 确保 macOS Touch ID / 通行密钥原生可用，且用户完成登录前全程 0 CDP 连接**以彻底规避 BotGuard），通过 `child_process.spawn` 直接跟踪 PID，注入 `TZ=<笼时区>`、`LANG`、独立 `0700` 临时目录 `--user-data-dir=/tmp/gulu-passkey-*`、`--proxy-server=socks5://127.0.0.1:<port>`、`--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1`、`--disable-quic`、`--disable-features=AsyncDns,DnsOverHttps` 与 `--no-service-autorun`；用户完成 Passkey 登录后点击 **「同步登录态回笼子并关闭」** 时，主进程直连 `127.0.0.1:<debugPort>` 执行一次性瞬态 `Storage.getCookies`（5s 硬超时，读完即断），按 `__Host-` / host-only / `.domain` / `SameSite` / `HttpOnly` / `Secure` 精确语义无损写入当前笼 `persist:cage-<id>` 分区（0 串笼、0 明文日志，0 Cookie 时防误关保留窗口），落盘后立即终止临时 Chrome 进程组、`rmSync` 彻底焚毁临时目录，并将停留在中间态挑战页的笼内标签自动跳回 `lastCleanEntryUrl`（或合法 `continue` 目标页 / `myaccount.google.com`，绝不死刷失效挑战 URL）；窗口自退、主动点击「仅关闭并清理」、笼子休眠/删除或 App 退出时同样 100% 清理（`0` 孤儿进程、`0` 磁盘残留）；
    - 开箱预置 3 个高频养号书签（`Gemini`、`查账号归属地 policies.google.com/terms`、`IP 纯净度检测 ip.net.coffee/claude`）且支持在全局设置中自由增删改与恢复默认；首个标签页默认进 Gemini，`+` 新建标签页默认进干净 Google 主页。
- **一等公民 B：终端（`xterm.js`）+ 代码编辑器（`Monaco Editor`）+ 项目文件树（面向 Antigravity CLI `agy`）**
  - **内置多标签高性能终端（`xterm.js`）**：经本地 Unix Domain Socket + `vsock` 直连无头底座内对应账号五重 Namespace 笼子的 PTY（支持 WebGL 渲染、`SIGWINCH` 尺寸同步与 `[✦ 启动 agy]` 快捷入口；终端内所见时区、网络、`127.0.0.1`、`HOME` 均严格隔离）。
  - **同笼 OAuth 自动回跳闭环**：笼内 `agy` CLI 发起 Google OAuth 登录 URL 时，由笼内 `$BROWSER` / `xdg-open` 钩子经 `vsock` + Unix Socket 通知 Electron 在**同一个笼子的 `WebContentsView` 中自动弹出新标签页**，直接复用已登录的该国 Google 账号一键确认授权，并将 OAuth 回调安全转发回该笼 `netns` 的 `127.0.0.1` 监听端口。
  - **按笼隔离的 VirtioFS 项目目录挂载**：仅将该笼子显式授权的本地项目文件夹经 VirtioFS 传入底座并 bind-mount 到该笼 `mntns` 的 `/workspace/<project>`（笼子 A 绝看不到授权给笼子 B 的其他项目目录，更看不到宿主机 `~` 或 `~/.ssh`）。
  - **实时项目文件树与可开关内置 `Monaco Editor` 代码编辑器**：集成 100% 本地离线打包的 VS Code 同源 `Monaco Editor`（支持一键展开/收起，日常轻量看 `agy` 改码与微调零窗口切换，重度重构随时与外部 VS Code / Antigravity IDE 无缝共用同一宿主机本地目录；提供多文件 Tab、按笼隔离、语法高亮、页内搜索替换、`Cmd+S` 保存、外部修改自动热重载与 SHA-256 未保存冲突保护），由 Electron 主进程通过 macOS 原生 `FSEvents` 监听宿主机授权目录实时刷新。
- **顶部锁区安全态势栏（Region Lock HUD）与实时状态栏**
  - 实时展示当前笼子的：**锁区绿盾（`🛡️ 🇮🇳 India Locked`）、出口 IP（支持一键打码）、实时代理延迟（ms）、目标国实时时钟与 IANA 时区（`Asia/Kolkata`）、Kill Switch 状态及引擎内存占用**。

---

### 5.2 演进规划（v1.1 / v1.2 / v2.0+）

1. **主流代理协议、本机 Clash 客户端一键导入与融合链式代理（v1.1 — 已完成发布）**：
   - **架构融合（保留现有护城河 + 吸收 `mihomo` 协议生态）**：在保留宿主机 Swift `CageProxyMultiplexer`（每笼独立本地端口、`<3.5ms` 双端物理 Kill Switch、按笼 RFC 1035 DNS 反查 `ATYP=0x03` 域名还原、休眠唤醒护盾）的前提下，随 `.dmg` 原生内嵌经 `SHA-256` 校验的 macOS `arm64` **`mihomo`（Clash Meta）** 独立子进程核心（附 `THIRD_PARTY_LICENSES` 合规声明）。
   - **按需懒加载与严格零直连隔离**：仅当存在笼子选用导入节点时才拉起全机唯一 1 个受控 `mihomo` 实例（全手动 SOCKS5/HTTP 场景 `0 MB` 增量）；监听 `127.0.0.1` 随机端口 + 随机高熵 `authentication` + `IN-USER` 按笼隔离分流 + 末尾强制 `MATCH,REJECT`（绝不直连）；自动探测并绑定宿主机物理网卡（如 `en0`），彻底绕过宿主机 Clash Verge 等客户端的 `utun` 防止套娃/串区。
   - **本机代理客户端只读扫描与多源节点池**：只读扫描本机 Clash Verge Rev、ClashX / ClashX Meta、Clash Party（Mihomo Party）、Clash Nyanpasu、FlClash、Clash Mi、Surge、ShadowsocksX-NG 配置（绝不启动原软件、不改原文件、不执行覆写脚本、剔除本地路径危险字段、识别私有加密配置并提示，严禁把本机 `127.0.0.1` 代理端口当作节点），同时支持订阅链接拉取与手动更新、本地 YAML/Conf 导入及 `vless://` / `vmess://` / `trojan://` / `ss://` / `hysteria2://` / `tuic://` 分享链接导入，内置按国家分组筛选与批量真延迟测速。
   - **「机场节点中转 × 静态住宅 ISP 出口」黄金混搭**：单节点与 2 跳链式代理的中转跳/出口跳均可自由混选「节点池导入节点」或「手动填写 SOCKS5/HTTP」，零门槛实现「Clash Verge 机场节点中转 → 自购静态住宅 ISP 出口」养号链路。
   - **顺手体验打磨**：翻译 macOS Keychain 锁定错误（`-25308`）为清晰的中文解锁引导。
2. **Google 账号归属地状态巡检与养号日历（v1.1+）**：辅助记录账号活跃天数与 `policies.google.com/terms` 国家版本核查记录。
3. **浏览器指纹细粒度调优与 Gemini Live 媒体权限面板（v1.1+）**：利用原生 `WebContentsView` 宿主机媒体栈优势，提供按笼受控开启麦克风语音对话（支持 Gemini Live 实时语音）及 User-Agent Client Hints 精细一致性巡检。
4. **更多 AI CLI 一键启用、账号笼子端到端加密备份 / iCloud Drive 跨 Mac 同步与全应用视觉重绘（v1.2 — 下一里程碑）**：
   - **多 AI CLI 一键启用（`Antigravity` 预装 + `Claude Code` / `Codex CLI` 按需安装，8 GB 稀疏盘扩容）**：在保留预装 `Antigravity`（底层 `agy` CLI）的基础上，将无头引擎升级至 `v0.2.1`（`8 GB` 稀疏 `ext4` 镜像 + `256 MB` `/tmp` + `drop_caches` 联动 Virtio-Balloon 物理内存回收，`.tar.zst` 压缩包仍维持 ~232 MiB 零膨胀）；支持在隔离终端与 `+ AI CLI ▾` 菜单内一键按需启用/安装 **Claude Code (`@anthropic-ai/claude-code`)**、**Codex CLI (`@openai/codex`)**；下载安装全程强制走当前笼子的锁区代理（0 宿主机直连漏包）并在装后自动清空临时缓存与验活，工具二进制与配置按笼隔离持久化于各自 `/data/cages/<id>/home`，所有 CLI 发起的 Google / Anthropic / OpenAI OAuth 授权链接统一通过同笼 `$BROWSER`/`xdg-open` 与 `127.0.0.1` 回调桥在同笼 `WebContentsView` 中闭环完成。
   - **底座闲置内存自动回收与「一键释放闲置缓存」**：除 CLI 安装完成后自动回收外，在关闭全部终端标签或终端/引擎后台空闲满 60 秒后自动补做一次轻量 `drop_caches` + Virtio-Balloon 脉冲回收（带防抖与冷却避免反复打扰活跃会话），并在全局设置无头引擎详情区提供 **`🧹 一键释放闲置缓存`** 按钮，实时展示回收前后底座内存变化并将积压的数百 MB Linux `buff/cache` 立即交还 macOS。
   - **生产级数据持久化与全链路防丢防误删加固（v1.2 发版前质量红线）**：
     - **独立持久化用户数据盘（`/dev/vdb` → `/data`）**：保持系统底座 `/dev/vda`（`rootfs.ext4`）只读不可变（保 `SHA-256` 校验与引擎热升级无损），新增独立持久化 APFS 稀疏数据盘 `<userData>/cages-data.ext4` 挂载至 `/data`，确保跨 App 重启与跨引擎热升级 **100% 永久保留**全部笼子的 CLI 二进制（`Claude Code` / `Codex CLI`）、CLI 登录凭证、`machine-id` 及 iCloud 恢复状态；
     - **引擎升级原子事务回滚与服务零破坏**：新引擎未成功启动前绝不删除旧引擎备份目录，启动失败自动原子回滚并保留运行中的节点池与 `mihomo` 服务；校验阶段支持真取消、校验失败强制清理损坏缓存禁止错误续传；
     - **工作台防误删、编码无损与组合操作安全**：废纸篓失败绝不静默降级为永久递归删除；保护 GBK 等非 UTF-8 文本文件不被静默破坏；切换笼子自动清理删除确认态防误删旧笼文件；退出应用拦截未保存编辑器代码；休眠后直接新建标签保留原标签列表，休眠与系统合盖叠加后唤醒可正常恢复联网。
   - **账号笼子端到端加密备份与 iCloud Drive 跨 Mac 同步**：
     - **跨 Mac Cookie 完整可用（彻底规避 macOS Chromium Safe Storage 密钥不互通问题）**：导出时通过 Electron 主进程 `ses.cookies.get({})` 内存读取解码后的 Cookie，连同 `CageProfile`（含持久化 `fingerprintSeed` 与自定义书签）、Keychain 代理账密（可选）及 Linux 笼内 CLI 凭证目录（`~/.gemini`、`~/.claude`、`~/.claude.json`、`~/.codex` 等）打包，并使用用户同步口令经 **`scrypt` + `AES-256-GCM`** 本地强加密为单笼 `.gulucage` 快照；在另一台 Mac 导入恢复时通过 `ses.cookies.set(...)` 自动以目标机 Keychain 重加密写回，确保 Mac mini ↔ MacBook Pro 切换后 Google / Claude / OpenAI 网页与 CLI 登录态 **100% 免重登立即可用**；
     - **零付费证书直连 macOS iCloud Drive**：通过 macOS 原生 iCloud Drive POSIX 目录（`~/Library/Mobile Documents/com~apple~CloudDocs/Gulugulu Cage Sync/`，同时支持用户自选任意同步文件夹如 Dropbox / Syncthing / 外接盘）实现兼容开源 Ad-hoc 自签名版的零依赖跨机同步，绝不向 iCloud 写入任何明文凭据或活体 SQLite 数据库；内置按笼 `sync-manifest.json` 时间戳/设备名/摘要冲突比对与「一键推送至 iCloud / 从 iCloud 拉取恢复 / 离线导出导入 `.gulucage`」操作，防止旧机器误覆盖新登录态。
   - **全应用 UI 设计系统重绘与新 App Icon 换装（v1.2 收官）**：待全部后端 IPC 与 v1.2 业务功能定型后，在零触碰后端虚拟化与主进程逻辑的前提下，对全应用视觉体系（主工作台三态、Onboarding、六维自检仪、节点池与混搭链式弹窗、多 AI CLI 终端栏、iCloud 同步面板与全局设置）进行统一深度视觉重绘，同步更新全新设计的 macOS `.icns` 应用图标并在双层原子更新器中集成 `touch` + `lsregister` 刷新 Dock/Finder 图标缓存，确保用户通过应用内一键更新即可原地换装。
5. **外部 IDE 桥接与影子副本 Diff 审批（v2.0）**：支持外部 Antigravity IDE / VS Code 通过隔离 Unix Socket / `vsock` 连接指定笼子，或提供文件修改 Diff 审批合并。

---

## 六、界面原型与交互布局（UI Wireframe）

```text
+-------------------------------------------------------------------------------------------------------------+
| ● ● ●  Gulugulu Cage   [🛡️ 锁区正常: 🇮🇳 India (103.21.xx.xx) | ⚡ 42ms | 🕒 Asia/Kolkata 18:06 | 引擎: 204MB] |
|                        模式切换: [ 🌐 Gemini 网页全屏 ]  [ ⚡️ 网页 + agy 分屏 (当前) ]  [ 💻 纯代码开发 ]     |
+----------+------------------+----------------------------------------+--------------------------------------+
| 账号笼子  | 项目文件树        | 代码编辑器 (Monaco): [main.py x][agent.ts]| 原生隔离浏览器 (WebContentsView 120fps)|
| (瞬切<0.1s)| (主进程实时监听)  |----------------------------------------|--------------------------------------|
| [🟢 印度1]| ▼ 📁 my-ai-app   |  1 | from antigravity import Agent     | [✦ Gemini x] [AI Studio] [+]         |
| 🇮🇳 IN-Pro|   ▼ 📁 src       |  2 |                                   | 书签: [Gemini][AI Studio][查归属地][IP]|
| 锁区在线  |     📄 main.py   |  3 | def run_workflow():               | 🔒 https://gemini.google.com/app     |
|          |     📄 agent.ts  |  4 |     # agy CLI 正在实时修改此文件    |--------------------------------------|
| [🟢 美区1]|   📄 README.md   |  5 |     pass                          |  ✦ Gemini (120fps Metal + Mac原生拼音)|
| 🇺🇸 US-AI |                  |                                        |                                      |
| 锁区在线  |                  +----------------------------------------+  你好！我已经分析了你上传的架构图，    |
|          |                  | 终端 (xterm.js): [ ✦ agy ] [ bash + ]  |  建议按以下三步优化你的模块...        |
| [❄️ 日区备]|                  |----------------------------------------|                                      |
| 🇯🇵 已冷冻|                  | in-cage:/workspace/my-ai-app$ agy      |  +--------------------------------+  |
| cgroup冻结|                  | ╭────────────────────────────────────╮ |  | 问问 Gemini...           [上传] |  |
|          |                  | │ Google Antigravity CLI (agy)       │ |  +--------------------------------+  |
| [ + 新建 ]| [+ 挂载本地目录]  | │ > 帮我根据右侧方案实现 main.py      │ |  (persist:cage-in + CDP 锁时区，与    |
| 谷歌笼子  |                  | ╰────────────────────────────────────╯ |   左侧 agy 100% 共用同一印度代理网关) |
+----------+------------------+----------------------------------------+--------------------------------------+
```

---

## 七、技术方案建议

### 7.1 技术栈与双核混合超低内存原理总览

| 层级 | v1.3 定稿技术选型 | 为什么既兼得 120fps 原生体验又极致省内存 |
| :--- | :--- | :--- |
| **硬件与系统基线** | **Apple Silicon (`arm64`) + macOS 14.0 Sonoma+** | 原生支持 Metal 120fps GPU 合成、`Virtualization.framework` 16KB 页微内核高速引导与 Virtio 内存气球实时回收。 |
| **桌面工作台与锁区浏览器** | **Electron + React / TypeScript + 原生 `WebContentsView`**（每笼独立 `session.fromPartition('persist:cage-<id>')` + 无常驻 CDP 全帧主世界时区/语言锁） | 所有账号共享同一套 Electron Browser / GPU 宿主基座，无需在 Linux VM 内重复跑多套图形栈；直接获得 120fps Metal 硬件加速、macOS 原生输入法（系统拼音/微信/搜狗）与原生快捷键手感，同时规避 Google BotGuard 对常驻 CDP 调试器的登录拦截。 |
| **常驻虚拟化与网关守护进程** | **Swift 6 `GuluguluCore` (`gulugulu-engine-host`)**（本地 Unix Domain Socket JSON-RPC + PTY 流服务） | 独立持有 `com.apple.security.virtualization` Entitlement，统一编排无头微内核 VM、Virtio Memory Balloon、Keychain 凭证、Pre-flight 国家熔断与 4 分片 `kqueue` `CageProxyMultiplexer` 代理网关（含按笼 DNS 反查 `ATYP=0x03` 域名还原），自身内存开销仅十余 MB。 |
| **单一共享无头微内核底座** | **单个无头 `VZVirtualMachine`（Debian Trixie `arm64`，Linux 6.12 `arm64-16k` 内核，彻底剥离 Sway/Chromium/fcitx5/字体包，预装 `agy`+Node+Python+Git 完整 `zstd` 分发包 ~230MB）** | **全机只交 1 份 Linux 内核内存税（空载常驻 ~200–230MB）**，冷启动 **< 1 秒**；所有笼子的 `agy` / Node / Python 进程共享同一份内核 Page Cache 与只读代码页，空闲内存通过气球驱动实时归还 macOS。 |
| **多账号 CLI 硬隔离容器层** | **Linux Kernel 五重 Namespaces (`netns` + `mntns` + `utsns` + `pidns` + `ipcns`) + `cgroup v2`**（由底座内轻量守护进程 `gulugulu-engined` 直接编排） | 每个 Google 账号的 CLI 环境拥有独立网络栈、独立 `127.0.0.1`、独立绑定挂载的 `/etc/localtime` 时区与 `/etc/machine-id`、独立 `/home/cage` 与 VirtioFS 子目录挂载；后台闲置笼子 `cgroup.freeze` 一键零 CPU 冻结。 |
| **Web + CLI 同源零泄漏网关** | **宿主机 `CageProxyMultiplexer`**（对上暴露每笼专属本地代理端口接 `WebContentsView`，对下暴露专属 `vsock` 通道接 Linux `netns` 的 `tun0` + `hev-socks5-tunnel`） | 浏览器与 `agy` CLI 在宿主机网关层 100% 汇入同一上游代理隧道与远端 TCP DNS；网关无直连回退分支、底座零默认 NAT 网卡并锁定 `net.vsock.ns_mode=local`，代理断连即双端物理断网，0 串流、0 泄漏。 |
| **内置终端、编辑器与 OAuth 桥** | **`xterm.js`**（经 Unix Socket + `vsock` 直连笼内 PTY）+ **`Monaco Editor`**（配合主进程监听宿主机授权目录）+ **同笼 OAuth 路由桥** | 业界最成熟的终端与 VS Code 同源代码编辑体验；笼内 `agy` OAuth 登录自动唤醒同笼 `WebContentsView` 新标签页并安全回传 `127.0.0.1` 授权回调。 |

### 7.2 内存预算对比（v1.3 双核混合架构 vs 传统多 VM 架构）

| 内存组成项 / 场景 | Gulugulu Cage (v1.3 双核混合架构) | `Claude-Cage`（Electron + 每账号独立 Lima Debian VM） | 优势对比 |
| :--- | :--- | :--- | :--- |
| **宿主工作台共享基座**<br>（Electron 主进程 + React UI + Metal GPU 进程） | **~220 – 280 MB**（全局仅 1 份） | ~250 – 320 MB | 持平，同享 120fps 原生渲染与 Mac 输入法 |
| **虚拟化底座内存税**<br>（Swift `gulugulu-engine-host` + 无头 Linux 微内核） | **~200 – 235 MB**（全局仅 1 个共享无头底座，含 `agy`+Node+Python+Git 分发包 ~230MB） | 每个账号独立拉起 1 台完整 Debian 13 VM（单台 ~2.5 – 3.5 GB） | **底座内存税直降 90%+**，且无需重复启动多台 VM |
| **每新增 1 个活跃账号增量**<br>（独立 `WebContentsView` 分区渲染 Gemini + 笼内 `agy` CLI / `hev-socks5-tunnel`） | **~350 – 520 MB / 账号**<br>（后台冷冻休眠笼子可压至 **< 50 MB**） | **~3.5 – 4.0 GB / 账号** | `agy` 二进制共享内核只读页，无重复 OS 开销 |
| **单账号全功能在线总内存** | **~0.8 – 1.0 GB** | **~4.0 GB** | **节省 ~75%** |
| **4 个国家账号同时在线总内存** | **~1.9 – 2.6 GB** | **~12.0 – 16.0 GB** | **节省 75%+（开 4 个号比竞品开 1 个号还小）** |

### 7.3 系统架构图（Electron 原生 `WebContentsView` + Swift 无头微内核多 `netns` 底座）

```mermaid
flowchart TB
    subgraph Workbench["macOS Host — Electron 原生工作台 (Apple Silicon Metal 120fps, macOS 14+)"]
        UI["React / TypeScript 工作台外壳 & 顶部锁区 HUD<br/>左侧多笼秒切栏 | 实时文件树 & Monaco Editor | xterm.js 多标签终端"]
        WCV_IN["🇮🇳 WebContentsView (persist:cage-in)<br/>Mac 原生输入法 | 主世界 Preload 锁 Asia/Kolkata & en-IN<br/>禁 Geolocation / WebRTC / QUIC / DoH"]
        WCV_US["🇺🇸 WebContentsView (persist:cage-us)<br/>Mac 原生输入法 | 主世界 Preload 锁 America/LA & en-US<br/>禁 Geolocation / WebRTC / QUIC / DoH"]
    end

    subgraph Daemon["macOS Host — Swift 引擎与网关守护进程 (gulugulu-engine-host)"]
        RPC["本地 Unix Domain Socket 服务<br/>(JSON-RPC 控制流 + PTY 字节流 + 同笼 OAuth 回跳桥)"]
        EngineMgr["EngineVMManager + Pre-flight Region Guard<br/>(管理唯一无头 VZVirtualMachine + Virtio Balloon + Keychain + 出口国熔断)"]
        ProxyHub["CageProxyMultiplexer (Web + CLI 统一零泄漏代理网关)<br/>每笼专属本地代理端口 + 专属 vsock 通道 | 强制远端 TCP DNS | 物理 Kill Switch"]
    end

    subgraph MicroVM["Single Shared Headless Micro-VM (Linux 6.12 arm64-16k, 预装工具链镜像 ~230MB, 无默认 NAT, 空载 ~230MB)"]
        EngineD["gulugulu-engined (vsock 容器编排 / PTY 分发 / cgroup.freeze / OAuth URL 捕获)"]

        subgraph CageIN["🇮🇳 印度 CLI 笼子 (5-NS + cgroup v2)"]
            IN_Env["TZ=Asia/Kolkata | en-IN | 独立 machine-id | 独立 tun0 & 127.0.0.1"]
            IN_Agy["agy CLI + Node/Python/Git (~/.gemini 独立凭证)"]
        end

        subgraph CageUS["🇺🇸 美区 CLI 笼子 (5-NS + cgroup v2)"]
            US_Env["TZ=America/LA | en-US | 独立 machine-id | 独立 tun0 & 127.0.0.1"]
            US_Agy["agy CLI + Node/Python/Git (~/.gemini 独立凭证)"]
        end
    end

    HostDirs["显式授权的本地项目文件夹"]
    ProxyIN(("🇮🇳 印度静态住宅代理"))
    ProxyUS(("🇺🇸 美国静态住宅代理"))

    UI <-->|"直接读写 + 目录监听实时刷新"| HostDirs
    HostDirs <-->|"VirtioFS + 按笼 mntns 子目录隔离挂载"| MicroVM

    UI <-->|"Unix Domain Socket (RPC / xterm.js PTY / OAuth 事件)"| RPC
    RPC --> EngineMgr
    EngineMgr --> ProxyHub
    RPC <-->|"AF_VSOCK 控制与 PTY 通道"| EngineD
    EngineD --> CageIN
    EngineD --> CageUS

    WCV_IN ==>|"session.setProxy() 强绑笼 A 本地网关端口 (零直连回退)"| ProxyHub
    CageIN ==>|"tun0 -> hev-socks5-tunnel -> 专属 vsock 隧道 A"| ProxyHub

    WCV_US ==>|"session.setProxy() 强绑笼 B 本地网关端口 (零直连回退)"| ProxyHub
    CageUS ==>|"tun0 -> hev-socks5-tunnel -> 专属 vsock 隧道 B"| ProxyHub

    ProxyHub ==>|"Pre-flight 印度出口校验通过"| ProxyIN
    ProxyHub ==>|"Pre-flight 美国出口校验通过"| ProxyUS
```

---

## 八、风险评估与应对方案

| 风险类别 | 具体风险描述 | 严重度 | 应对与缓解策略 |
| :--- | :--- | :--- | :--- |
| **1. 跨笼状态串号与侧信道隔离红线（浏览器分区 + Linux 容器双层）** | 多个 Google 账号同时运行在同一个 Electron 实例与同一个共享 Linux 微内核底座中，如何确保 Cookie、缓存、本地端口、进程与代码目录 100% 互不可见？ | 高（架构核心红线） | 1. **浏览器层硬隔离**：每个笼子独占 `session.fromPartition('persist:cage-<id>')`，存储目录、Cookie、IndexedDB、Cache、Service Worker 与代理配置完全隔离；<br>2. **底座层五重 Namespace + `vsock` 锁死**：启用 `CLONE_NEWNET`（独立 `tun0` 与 `127.0.0.1`）、`CLONE_NEWNS`（独立 `/etc/localtime`、`/etc/machine-id` 与按笼 VirtioFS 子目录挂载）、`CLONE_NEWPID`、`CLONE_NEWUTS`、`CLONE_NEWIPC`，并在内核锁定 `net.vsock.ns_mode=local`；<br>3. **同笼 OAuth 定向路由**：OAuth 弹窗与 `127.0.0.1` 回调严格按 `cage_id` 点对点绑定，自动化红线测试验证跨笼零可见。 |
| **2. 宿主机原生 `WebContentsView` 暴露宿主机真实环境特征风险** | 浏览器上移至 macOS 宿主机后，若页面加载早于代理/CDP 注入，或触发 WebRTC / QUIC / 内置 DoH / 系统定位，可能泄露宿主机英国时区、语言或真实 IP。 | 高（防改区核心红线） | 1. **先锁后开（Gate-before-Navigate）**：在创建任何页面导航前，必须先完成 Pre-flight 出口国校验、`session.setProxy()` 绑定（无 `DIRECT` 回退）以及 CDP `Emulation.setTimezoneOverride` / `setLocaleOverride` 与 `Accept-Language` 拦截注入；<br>2. **全局封死旁路**：Chromium 启动与会话层强制禁用 QUIC 与内置 DoH、锁定 WebRTC `disable_non_proxied_udp`、`setPermissionRequestHandler` 永久拒绝 `geolocation`；<br>3. 纳入 `browserleaks.com`（IP / DNS / JS 时区语言 / WebRTC / Geolocation）自动化回归验收。 |
| **3. 代理 IP 本身质量与手机端混登导致的改区风险** | 软件能 100% 锁死 Mac 端 Web + CLI 环境，但若用户使用了被 Google 标记的高危万人骑机房 IP，或同时在英国日常手机 App（开着 GPS 定位的 Gmail/YouTube）混登该印度号，仍会被手机信号拖回英国。 | 高 | 1. 启动前预检除了做「出口国家熔断」，同时检测并提示 IP 的 ASN 类型（推荐静态住宅/ISP 代理）；<br>2. 新手引导明确列出「养号防改区三不要」（不要在未隔离手机 App 混登、不要频繁换国家节点、不要用劣质万人骑机房节点）。 |
| **4. Electron + Swift 守护进程双进程协同与虚拟化权限签名** | `gulugulu-engine-host` 需要 `com.apple.security.virtualization` Entitlement，且需与 Electron 主进程保持可靠生命周期同步；首次启动需下载引擎镜像包。 | 低～中 | 1. `Makefile` 与打包流水线对 `gulugulu-engine-host` 独立附加虚拟化 Entitlements（本地开发一键 Ad-hoc 自签名，正式 `.dmg` 走 Developer ID 签名公证），由 Electron 主进程托管启停与心跳守护；<br>2. 剥离图形栈后预装 `agy`+Node+Python+Git 的无头引擎压缩包仅 **~230MB**（宽带数秒～十余秒下完，零 Docker/Xcode 外部依赖），支持 `SHA-256` 强校验、断点续传与离线手动导入。 |
| **5. 跨重启数据寿命、误删与组合操作回归风险** | 浏览器、终端（Linux HOME）、宿主机项目目录与引擎镜像分属不同存储层，跨重启、升级失败或跨模块连续操作时易出现静默丢数据或状态卡死。 | 高（发版质量红线） | 1. 严格分离不可变系统镜像（`/dev/vda`）与持久化用户数据盘（`/dev/vdb` → `/data`），严禁废纸篓失败静默降级永久删除，引擎升级坚持「新版本启动就绪后再清旧备份」事务回滚；<br>2. 每版正式发布前强制通过独立只读红队审计门禁（见 [docs/RELEASE_AUDIT_CHECKLIST.md](./RELEASE_AUDIT_CHECKLIST.md)），确保 **0 P0 数据丢失、0 静默永久删除、0 升级不可回滚缺陷** 且跨模块组合操作全部纳入自动化回归。 |
| **6. Electron 无系统原生 Passkey UI 权限导致登录挂起与用户自行打开外部浏览器直连泄漏风险** | Electron `WebContentsView` 无 Apple 私有浏览器通行密钥权限，调用 `navigator.credentials.get({ publicKey })` 时易卡死挂起；若用户无奈自行打开宿主机默认浏览器（如 Safari 或未绑本笼代理的 Chrome）去登录或添加 2FA，会瞬间暴露宿主机真实宽带 IP、系统时区与本地 DNS。 | 高（防改区与登录体验红线） | 1. **优先优雅降级防挂起**：主世界 Preload 以原生签名伪装将 `PublicKeyCredential` 平台/条件/跨设备通行密钥能力置 `false`，并对 `publicKey` 凭证请求秒级返回标准 `NotAllowedError`，触发 Google 自动降级至密码 / TOTP 2FA；<br>2. **受控锁区临时 Chrome 应急通道与一键 Cookie 回迁（Fail-Closed + 零 BotGuard 干扰）**：仅在笼子预检通过、非休眠、未开启 Kill Switch 且仅针对 `https://` URL 时，以 `0700` 独立临时目录 + 强绑本笼 `socks5://127.0.0.1:<port>` + 远端 DNS（`MAP * ~NOTFOUND`）+ 禁 QUIC/DoH/AsyncDns + 注入本笼 `TZ`/`LANG` + 本地回环随机 `debugPort`（禁 `--enable-automation`、登录全程零 CDP 连接）拉起本机 Chromium 系浏览器（**严禁回退 Safari 或宿主机直连**）；支持登录后一键瞬态拉取 `Storage.getCookies` 精准写回本笼 `persist:cage-<id>`（0 串笼、0 明文日志、0 Cookie 防误关）并立即终止进程组、彻底焚毁临时目录。 |
