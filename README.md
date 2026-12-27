<div align="center">
  <img src="./Resources/GuluguluCage-icon.svg" width="96" height="96" alt="Gulugulu Cage Icon" />

  <h1>Gulugulu Cage</h1>

  <p>
    <strong>专为 Apple Silicon Mac 打造的超轻量开源 Google 账号锁区养号与 Antigravity AI 开发一体化工作台</strong>
  </p>

  <p>
    <img src="https://img.shields.io/badge/Platform-macOS%2014.0%2B%20(Sonoma)-0f172a?style=flat-square&logo=apple&logoColor=white" alt="macOS 14.0+" />
    <img src="https://img.shields.io/badge/Arch-Apple%20Silicon%20(arm64)-059669?style=flat-square&logo=apple&logoColor=white" alt="Apple Silicon arm64" />
    <img src="https://img.shields.io/badge/Release-v1.2.1-10b981?style=flat-square" alt="v1.2.1" />
    <img src="https://img.shields.io/badge/License-MIT-334155?style=flat-square" alt="MIT License" />
  </p>

  <p>
    <a href="#核心特性与竞品对比">为什么选择 Gulugulu Cage</a> ·
    <a href="#产品实机界面">实机展示</a> ·
    <a href="#v13-双核混合架构与实测指标">双核架构与实测数据</a> ·
    <a href="#零门槛安装与防改区指南">零门槛安装</a> ·
    <a href="#开发者构建打包与红蓝验收">源码构建与打包</a>
  </p>
</div>

---

**Gulugulu Cage（咕噜咕噜笼子）** 采用创新的 **v1.3 双核混合架构**：将 **Electron 原生 `WebContentsView` 锁区浏览器**（120fps Metal GPU 硬件加速 + macOS 原生输入法）与 **Swift `Virtualization.framework` 单共享无头 Linux 6.12 微内核底座**（五重 Linux Namespace 容器硬隔离）融于一体。

在将多账号并发内存比传统多虚拟机方案砍掉 **75%–90%**（实测 **4 国全功能并发在线总物理内存仅 `1.05 GB`**）的同时，为每个 Google 账号提供 **Gemini 网页版与 Antigravity CLI (`agy`) 100% 同源的零泄漏代理网关、六维防改区护盾、一键扫描导入本机 Clash Verge / ClashX 节点池、机场中转 × 静态住宅 ISP 2 跳混搭链式代理、按笼持久化确定性硬件指纹隔离** 以及 **内置文件树 + Monaco Editor + `xterm.js` 同笼 OAuth 开发闭环**，彻底根治跨区 Google 账号归属地静默漂移（被强制改区锁定 365 天）。

---

## 产品实机界面

### 1. `⚡️ 网页 + agy 分屏` 一体化锁区工作台
单窗口同时集成**左侧多国账号笼子秒切栏**、**实时 FSEvents 项目文件树**、**离线内置 `Monaco Editor`**、**直连五重 Namespace 容器的 `xterm.js` 终端（预装 `agy` CLI）**与**右侧 120fps 原生 `WebContentsView` 锁区浏览器**（支持深色黑曜石 / 浅色日光 / 跟随系统三态主题与三态布局秒切）：

![Gulugulu Cage 网页 + agy 分屏一体化工作台](./docs/images/workbench-split-light.png)

### 2. 可视化「🛡️ 六维锁区启动自检仪」与跨区防呆熔断
每次冷启动激活笼子或 Mac 合盖异地唤醒时，先阻塞一切业务请求并逐项核验**代理连通与出口国匹配、远端 TCP DNS、物理级 Kill Switch、IANA 时区与全量 Locale 锁、WebRTC/QUIC 旁路封堵、硬件定位永久拒绝**六维护盾；一旦误配非目标国节点立即红灯熔断拦截，绝不发出半字节脏流量：

![六维锁区启动自检仪](./docs/images/preflight-shield-dark.png)

### 3. 一键导入 Clash 节点池、「机场中转 × 住宅出口」混搭与首次开箱零依赖引导
支持 **只读一键扫描导入本机 Clash Verge Rev / ClashX / Clash Party / FlClash / Surge 等配置**、订阅链接刷新与主流加密协议分享链接（VLESS / VMess / Trojan / SS / Hysteria2 / TUIC），按需懒加载单实例受控 `mihomo` 核心（全手动 SOCKS5/HTTP 模式 **0 MB 增量**）并自动绑定物理网卡绕过宿主机 TUN 防套娃；支持 **单节点** 与 **2 跳混搭链式代理（如机场 VLESS 中转 → 自购静态住宅 SOCKS5/HTTP 出口，双跳密码独立托管于 macOS Keychain，带同入口/双 Vision 智能防呆）**，一键探测出口自动匹配国家与城市级 IANA 时区；首次打开 `.app` 无需安装 Docker、Xcode 或 Homebrew，一键流式校验部署 ~232 MiB 无头引擎包即刻开箱：

| 节点优先「2 跳链式代理」新建笼子向导 | 小白零依赖首次开箱 Onboarding 向导 |
| :---: | :---: |
| ![2 跳链式代理新建笼子向导](./docs/images/cage-wizard-chain.png) | ![首次开箱零依赖 Onboarding 向导](./docs/images/onboarding-wizard.png) |

---

## 核心特性与竞品对比

### v1.2.0 核心亮点

- **多 AI CLI 一键隔离安装与同笼 OAuth 闭环**：除预装 `agy` 外，支持在终端栏按需一键为当前笼独立安装与启动 **Claude Code**、**Gemini CLI**、**Codex CLI**，全程走本笼锁区代理并在同笼 `WebContentsView` 完成 Google / Anthropic / OpenAI OAuth 登录回调，跨笼凭证零串扰。
- **iCloud 端到端加密跨机同步与 `.gulucage` 离线迁移**：采用 `scrypt + AES-256-GCM` 端到端加密与跨 Mac Cookie 内存级无损重加密，支持免付费证书 iCloud Drive 零明文同步（带冲突拦截保护）及 `.gulucage` 单文件离线备份迁移。
- **`/dev/vdb` 独立持久化数据盘 + 自动/一键页缓存释放**：只读不可变系统盘（`/dev/vda`）与独立 `ext4` 数据盘（`/dev/vdb`）解耦，引擎热升级与重启 100% 保留笼内 CLI 与 Home 数据；内置终端关闭/后台空闲自动回收及设置面板一键释放 Guest 页缓存。
- **Graphite & Iris 全应用 UI 重绘与全新 App Icon**：升级 Porcelain Day / Graphite Night 双主题三态设计系统、统一线性图标体系、工作台草稿与非 UTF-8 编码防损保护，以及遵循 macOS 超椭圆规范的全新高清应用图标。

围绕「在 Mac 上长期稳定养多个不同国家的 Google AI 账号（印区 / 美区 / 日区 / 欧区等），同时高频使用 **Gemini 网页版** 与 **`agy` / Claude Code / Gemini CLI / Codex CLI** 开发本地项目」的真实痛点，Gulugulu Cage 与现有方案的核心差异如下：

| 对比维度 | **Gulugulu Cage (v1.3)** | `Claude-Cage`（多 Lima VM） | 商业指纹浏览器（AdsPower 等） | 通用虚拟化（OrbStack / UTM） |
| :--- | :--- | :--- | :--- | :--- |
| **4 账号并发物理内存** | **实测 `1.05 GB`**（1 个共享无头微内核 + 多 `5-NS` 容器） | ~12 – 16 GB（每账号独立起 ~4 GB 完整 Debian VM） | ~1.5 – 2.5 GB（仅浏览器进程） | ~4 – 10 GB（无浏览器联动） |
| **网页端浏览与打字手感** | **120fps Metal 原生加速 + macOS 原生拼音/微信输入法** | 120fps 原生渲染 + 原生输入法 | 宿主机渲染流畅 | VM 内 GUI 软渲染掉帧，`fcitx5` 输入体验割裂 |
| **Web + 多 AI CLI 同源** | **100% 强制同源**（`agy` / Claude Code / Gemini CLI / Codex CLI 共用同一 `CageProxyMultiplexer` 出口、远端 TCP DNS 与同笼 OAuth 浏览器） | 支持 VM 内 CLI，但专为 Claude 设计，缺 Google 改区防护 | **不支持 CLI**（宿主机终端跑 CLI 瞬间跨洲分身触发风控） | 无内置同源锁区浏览器与同笼 OAuth 回跳桥 |
| **Google 六维防改区锁** | **无常驻 CDP 主世界 Preload 锁时区 & 8 大 `Intl.*([])`/Worker/iframe + 禁 QUIC/WebRTC/DoH/定位 + 跨区熔断** | 未覆盖 Google 严苛的 QUIC、EDNS、定位与国家熔断信号 | 侧重防电商关联，无 CLI 容器级 `/etc/localtime` 同源对齐 | 默认走宿主机 NAT 网络，代理抖动即暴露真实宽带 IP |
| **按笼独立硬件指纹隔离** | **内置确定性 Canvas 2D / WebGL / Audio 微扰**（同笼跨重启恒定、跨笼 100% 互异，零 BotGuard 拦截） | 无按笼确定性硬件指纹微扰 | 商业付费核心功能（闭源按席位按月收费） | 无 |
| **主流代理协议与混搭链式** | **内置按需受控单实例 `mihomo` + Swift 网关融合**：一键只读扫 Clash Verge/ClashX，支持 VLESS/Trojan/SS/Hy2、**机场中转 × 静态住宅出口 2 跳混搭**、物理网卡防 TUN 套娃与 `ATYP=0x03` 域名还原 | 内置 `mihomo` 支持订阅与链式，但多账号需叠加多台 Lima VM | 仅手动 SOCKS5/HTTP，账密多存于云端服务器 | 需自行编写透明网关与 `nftables` |
| **开源与零依赖开箱** | **100% MIT 开源（`mihomo` 独立子进程合规附 `THIRD_PARTY_LICENSES`），双击 `.dmg` 零 Docker / 零 Xcode 开箱即用，内置应用+引擎双层 `SHA-256` 一键热更新** | 依赖外部 Lima 与大型多 GB 镜像 | 闭源商业 SaaS | 需大量手工网络/容器配置 |

---

## v1.3 双核混合架构与实测指标

### 系统架构图

```mermaid
flowchart TB
    subgraph Workbench["macOS Host — Electron 原生工作台 (Apple Silicon Metal 120fps, macOS 14+)"]
        UI["React / TypeScript 一体化外壳 & 顶部六维锁区 HUD<br/>多国笼子秒切栏 | 实时 FSEvents 文件树 & Monaco Editor | xterm.js 多标签终端"]
        WCV_IN["🇮🇳 WebContentsView (persist:cage-in)<br/>Mac 原生输入法 | 零 CDP 主世界锁 Asia/Kolkata & en-IN<br/>独立确定性指纹 | 禁 Geolocation / WebRTC / QUIC / DoH"]
        WCV_US["🇺🇸 WebContentsView (persist:cage-us)<br/>Mac 原生输入法 | 零 CDP 主世界锁 America/Los_Angeles & en-US<br/>独立确定性指纹 | 禁 Geolocation / WebRTC / QUIC / DoH"]
    end

    subgraph Daemon["macOS Host — Swift 虚拟化与网关守护进程 (gulugulu-engine-host)"]
        RPC["Unix Domain Socket 服务<br/>(JSON-RPC 控制流 + PTY 字节流 + 同笼 OAuth 回跳桥)"]
        EngineMgr["EngineVMManager + Pre-flight Region Guard<br/>(唯一无头 VZVirtualMachine + Virtio Balloon + Keychain + 出口国熔断 + 休眠唤醒防漏)"]
        ProxyHub["CageProxyMultiplexer (4 分片 kqueue 统一零泄漏代理网关)<br/>单节点 & 2 跳链式代理 | 按笼 DNS 反查 ATYP=0x03 域名还原 | 物理级 Kill Switch"]
        Mihomo["按需懒加载单实例受控 mihomo (可选 0MB 空载)<br/>只读扫描 Clash Verge / 节点池 | IN-USER 按笼分流 + MATCH,REJECT<br/>绑定物理网卡 (en0/en1) 绕过宿主机 TUN"]
    end

    subgraph MicroVM["单一共享无头 Linux 微内核底座 (Linux 6.12 arm64-16k, 零默认 NAT 网卡, 冷启动 0.72s)"]
        EngineD["gulugulu-engined (AF_VSOCK 五重 Namespace 编排 / PTY 分发 / cgroup.freeze / OAuth 捕获)"]

        subgraph CageIN["🇮🇳 印度 5-NS 容器笼 (net+mnt+uts+pid+ipc + cgroup v2)"]
            IN_Env["独立 /etc/localtime (IST) | en_IN | 独立 machine-id | 独立 tun0 & 127.0.0.1"]
            IN_Agy["agy CLI 1.5.30 + Node 22 + Python 3.13 + Git (独立凭证 & /workspace)"]
        end

        subgraph CageUS["🇺🇸 美区 5-NS 容器笼 (net+mnt+uts+pid+ipc + cgroup v2)"]
            US_Env["独立 /etc/localtime (PST) | en-US | 独立 machine-id | 独立 tun0 & 127.0.0.1"]
            US_Agy["agy CLI 1.5.30 + Node 22 + Python 3.13 + Git (独立凭证 & /workspace)"]
        end
    end

    HostDirs["显式授权的宿主机本地项目目录"]
    ProxyIN(("🇮🇳 印度静态住宅 / 链式出口"))
    ProxyUS(("🇺🇸 美国静态住宅 / 链式出口"))

    UI <-->|"零延迟读写 + FSEvents 实时刷新"| HostDirs
    HostDirs <-->|"VirtioFS + 按笼 mntns 子目录精确挂载"| MicroVM

    UI <-->|"Unix Domain Socket (RPC / PTY / OAuth)"| RPC
    RPC --> EngineMgr
    EngineMgr --> ProxyHub
    RPC <-->|"AF_VSOCK"| EngineD
    EngineD --> CageIN
    EngineD --> CageUS

    WCV_IN ==>|"session.setProxy() 强绑笼 A 本地端口 (零 DIRECT 回退)"| ProxyHub
    CageIN ==>|"tun0 -> hev-socks5-tunnel -> 专属 vsock 通道 A"| ProxyHub

    WCV_US ==>|"session.setProxy() 强绑笼 B 本地端口 (零 DIRECT 回退)"| ProxyHub
    CageUS ==>|"tun0 -> hev-socks5-tunnel -> 专属 vsock 通道 B"| ProxyHub

    ProxyHub ==>|"手动 SOCKS5/HTTP 直出或经按需 mihomo 协议翻译"| Mihomo
    Mihomo ==>|"Pre-flight 印度出口校验通过"| ProxyIN
    Mihomo ==>|"Pre-flight 美国出口校验通过"| ProxyUS
```

### 真机红蓝对抗实测指标表（Apple Silicon `arm64`, `make verify-4.4`）

以下数据均来自非目标国宿主机环境（`TZ=Europe/London LANG=en_GB.UTF-8 LC_ALL=en_GB.UTF-8`）下的自动化终验实测报告：

| 核心验收指标 | 实测数值 (`v1.0.0`) | 设计红线 / 行业参照 | 测量口径与说明 |
| :--- | :--- | :--- | :--- |
| **4 国全功能并发整机物理内存** | **`1,049.41 MB` (`1.03 GB`)** | `≤ 2,867.2 MB` (`2.8 GB`)<br>（多 VM 竞品约 `12–16 GB`） | `/usr/bin/footprint` + `proc_pid_rusage` 实测 🇮🇳/🇺🇸/🇯🇵/🇫🇷 4 笼同时在线（8 个 Electron 进程 `623.56 MB` + `gulugulu-engine-host` `15.13 MB` + `VirtualMachine` `410.72 MB`） |
| **无头 Linux 6.12 微内核冷启动** | **`0.72 s`** | `< 2.0 s` | 独立 `.dmg` 安装包首次流式部署引擎后免重启冷启动至 `AF_VSOCK` 容器编排就绪 |
| **预装全套工具链引擎分发包体积** | **`232.99 MiB` (`244.30 MB`)** | 轻量免 Docker 分发 | `gulugulu-engine-arm64.tar.zst`（`v0.2.2`，含 Linux `6.12.122+deb13-arm64-16k`、`/dev/vdb` 独立持久化数据盘、`agy 1.5.30`、Node `22.24.0`、Python `3.13.5`、Git `2.47`、`ripgrep 14.1`） |
| **独立桌面安装包体积 (`.dmg`)** | **`141.75 MiB` (`148.63 MB`, `v1.2.1`)** | 原生 `arm64` 独立包 | `Gulugulu-Cage-1.2.1-arm64.dmg`（内嵌签名 `gulugulu-engine-host`、受控 `mihomo v1.19.35`、离线 `Monaco Editor` 与 `xterm.js`） |
| **已在线多国笼子切换延迟** | **`< 15 ms`** | `< 50 ms`（零重检打断） | 左侧边栏或 `Cmd+1..9` 瞬切活跃 `WebContentsView` 与终端上下文 |
| **4 国并发跨笼隔离与零宿主机泄漏** | **`0` 泄漏 / `4×4` 全异** | **架构绝对红线** | 出口 IP、远端 TCP DNS、时区、8 大 `Intl.*([])`、Web Worker/iframe、Canvas/WebGL/Audio 指纹、`/etc/machine-id`、`127.0.0.1`、`/workspace` 100% 隔离，`0` 处 `Europe/London` 或 `en-GB`/`zh-CN` 泄漏 |
| **Hypervisor 与宿主逃逸套接字审计** | **`0` 个非代理公网套接字** | **`0` 逃逸红线** | `lsof` 审计 `com.apple.Virtualization.VirtualMachine` 公网套接字 = `0`，Linux Root Namespace 仅 `lo` 且 `0` 路由 |

---

## 零门槛安装与防改区指南

### 系统要求
- **芯片架构**：仅支持 **Apple Silicon**（M1 / M2 / M3 / M4 及以上，`arm64`）
- **操作系统**：**macOS 14.0 Sonoma** 或更高版本（直接调用系统原生 `Virtualization.framework`，**无需安装 Docker、Xcode 或任何命令行依赖**）

### 小白三步开箱安装

1. 前往 [GitHub Releases](../../releases) 下载最新 `Gulugulu-Cage-1.2.1-arm64.dmg`（约 `142 MiB` / `149 MB`；网络受限环境可同时下载同目录下的 `gulugulu-engine-arm64.tar.zst` 与 `manifest.json` 供离线导入）。
2. 双击打开 `.dmg`，将 **`Gulugulu Cage.app`** 拖入 **`Applications`（应用程序）** 文件夹。
   > **提示（开源自签名版首次打开放行）**：若你下载的是未附加付费 Apple Developer ID 公证的社区构建版（或自行执行 `make package-dmg` 产出的本地包），首次打开前请在「终端（Terminal）」执行一次以下命令移除下载隔离属性：
   > ```bash
   > xattr -cr "/Applications/Gulugulu Cage.app"
   > ```
3. 打开 **Gulugulu Cage**：
   - 首次启动会自动进入 **Onboarding 引导向导**：Step 1 一键高速下载（支持断点续传与四重 `SHA-256` 强校验）或离线导入 `gulugulu-engine-arm64.tar.zst`，数秒内免重启自动拉起无头微内核底座（若您是从 `v1.1.x` 升级的老用户，升级安全引擎完成后会自动恢复全部原有笼子直接返回主工作台，无需重复建笼）；
   - 新用户在 Onboarding Step 2（及工作台 **「新建谷歌笼子」**）中，可直接点 **「订阅导入」** 一键只读扫描复用电脑上的 **Clash Verge Rev / ClashX / Clash Party / FlClash / Stash / Surge** 节点，导入机场订阅或分享链接，或配置 **「机场节点中转 → 自购静态住宅 SOCKS5/HTTP 出口」** 2 跳混搭链式代理，点击 **「⚡ 检测节点并自动匹配地区与时区」** / **「先测速 & 验证出口国家」** 自动锁定国家、城市时区与语言，即可开启 120fps Gemini 网页版养号与 `agy` CLI 隔离开发！

### 内置「应用 + 无头引擎」双层一键安全更新

Gulugulu Cage 内置完全不依赖 `Squirrel.Mac`（同时兼容开源 **Ad-hoc 自签名 `.app`** 与正式 **Developer ID 公证版**）的双层原子热更新引擎：

- **克制不打扰的版本提示**：默认在启动后静默检查一次 GitHub Releases（支持在右上角 **`⚙️ 设置 → 软件更新`** 或环境变量 `GULUGULU_UPDATE_FEED_URL` 配置自定义镜像源，网络离线静默降级绝不弹窗）；发现新版本时仅在右上角 **`⚙️`** 图标亮起极简翡翠绿圆点，亦可随时通过菜单栏 **`Gulugulu Cage → 检查更新…`** 手动触发。
- **双层独立比对，省流量不重下引擎**：分别比对桌面应用 `Semver` 版本与 `<userData>/engine/manifest.json`（`imageVersion` + `archive.sha256`）——日常仅更新桌面应用时**绝不重复下载 ~232 MiB 无头引擎包**；当无头引擎底座有独立新版时，支持优雅停机、四重 `SHA-256` 校验替换并免重启热拉起新版微内核 VM。
- **四重防篡改审计与原位原子替换**：应用更新自动拉取同 Release 的 `SHA256SUMS.txt` 进行流式 `SHA-256` 强校验（损坏或篡改立即销毁阻断），静默只读挂载 `.dmg` 核验 `CFBundleIdentifier`、深层代码签名与内嵌 `gulugulu-engine-host` 的 `com.apple.security.virtualization` 虚拟化权限后，通过独立脱离进程在同级目录完成 `.backup` 原子替换（异常秒级自动回滚）并自动重启新版 `.app`，原有笼子配置、浏览器 `persist:cage-*` 登录态、Keychain 密码、引擎镜像与 `agy` 凭证 **100% 无损保留**。

### 🛡️ Google 账号防改区三原则（必读）

软件已在 Mac 端 100% 物理锁死 Web 与 CLI 的全部网络及环境信号，但日常养号仍请务必遵守以下三条铁律：

1. **严禁在未隔离的手机 App 或宿主机普通浏览器混登**：切勿将印区/美区账号同时登录在日常开启 GPS / Wi-Fi 定位的国内或英国手机 Gmail / YouTube / Google Maps App 上，手机端高权重硬件定位信号会直接覆盖桌面端保护将账号拖回本地。
2. **长期固定同一目标国家节点，忌跨国频繁横跳**：每个笼子一旦选定国家（如 `🇮🇳 India`），请长期保持使用该国节点；若不小心配错其他国家代理，Gulugulu Cage 的启动预检与唤醒复检会自动红灯熔断保护你。
3. **优选纯净静态住宅 / ISP 节点**：尽量避免使用万人共用的廉价机房节点；推荐使用「本机高速前置代理（第 1 跳）→ 目标国独享静态住宅 ISP 代理（第 2 跳）」链式组合，兼顾低延迟与最高账号信誉度。

---

## 开发者构建、打包与红蓝验收

### 本地源码开发依赖
- Apple Silicon Mac（macOS 14.0+）
- Swift 6 工具链（Xcode 16+ 或 Command Line Tools）
- Node.js 22 LTS & npm
- Docker Desktop / OrbStack / Colima（**仅首次从源码构建 Linux 无头引擎镜像 `make build-engine` 时需要**；日常运行与打包好的 `.app` 均零 Docker 依赖）

### 常用命令速查

```bash
# 1. 构建（或校验命中缓存）无头 Linux 6.12 arm64 引擎镜像包 (.build/engine/) 与锁定版 mihomo (.build/mihomo/)
make ensure-engine          # 强制全新重编可执行: make build-engine
make ensure-mihomo          # 拉取并校验官方 mihomo darwin-arm64 二进制 (SHA-256 锁定)

# 2. 编译并自签名 Swift 虚拟化与代理网关守护进程 (.build/release/gulugulu-engine-host)
make build-engine-host

# 3. 编译 Electron 主进程、Preload 与离线 React/Monaco/xterm 前端工作台（首次或新增依赖请先 cd desktop && npm ci）
make build-desktop

# 4. 本地开发态一键启动桌面工作台
make run-desktop

# 5. 重新从源 SVG 生成 macOS 高清应用图标 (Resources/GuluguluCage.icns)
make build-icon

# 6. 一键打包独立 Gulugulu Cage.app + Release 安装镜像 dist/release/Gulugulu-Cage-1.2.1-arm64.dmg
#    （同步生成 dist/release/{Gulugulu-Cage-1.2.1-arm64.dmg, gulugulu-engine-arm64.tar.zst, manifest.json, SHA256SUMS.txt}）
make package-dmg
```

### 正式 Developer ID 签名与 Apple 公证打包

`scripts/package-dmg.sh` 原生支持**本地 Ad-hoc 自签名（默认）**与**正式 Developer ID Hardened Runtime 签名 + Apple `notarytool` 公证装订**双模式（内层 `gulugulu-engine-host` 严格独立保留 `com.apple.security.virtualization`，外层 Electron 启用 JIT/WASM Hardened Runtime）：

```bash
APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID1234)" \
APPLE_NOTARY_KEYCHAIN_PROFILE="gulugulu-notary-profile" \
make package-dmg
```
（亦可传入 `APPLE_ID` + `APPLE_TEAM_ID` + `APPLE_APP_SPECIFIC_PASSWORD` 替代 `APPLE_NOTARY_KEYCHAIN_PROFILE`，或通过仓库内置的 [`.github/workflows/release.yml`](./.github/workflows/release.yml) 推送 `v*` Tag 自动构建发布 GitHub Release。）

### 运行全链路 4 国并发红蓝终验与独立 `.dmg` 冒烟测试

```bash
# 在 Europe/London (en_GB.UTF-8) 非目标国宿主机环境下并发拉起 🇮🇳/🇺🇸/🇯🇵/🇫🇷 4 国全功能笼子：
# 实测零泄漏、跨笼隔离、/usr/bin/footprint <= 2.8GB 物理内存红线、lsof 零逃逸审计，
# 并挂载 .dmg 拷贝至 /tmp 脱离源码目录完成零依赖 Onboarding 下载、0.7s 冷启动与首笼激活全闭环验收：
make verify-4.4

# 真实独立打包 Gulugulu Cage.app 从 1.0.0 一键在线校验升级至 1.0.1 原位原子替换与自动重启端到端验收
# （含篡改 DMG SHA-256 拦截、开发态防误删保护、引擎独立热升级及 userData / Keychain 100% 无损保留验证）：
make verify-updater

# 内嵌单实例 mihomo、9 类本机代理客户端只读扫描、IN-USER 双笼隔离、MATCH,REJECT 零直连与混搭链式前端全链路验收：
make verify-5.1
make verify-5.2

# 多 AI CLI 隔离安装与同笼 OAuth、AES-256-GCM 跨机同步、/dev/vdb 持久化回滚及工作台防误删 RC 全套验收：
make verify-6.1
make verify-6.2
make verify-rc
```

### 仓库目录结构

```text
.
├── Sources/
│   ├── GuluguluCore/          # Swift 6 核心库：Virtualization VM 管理、4 分片 kqueue 代理网关、2 跳链式预检、Keychain 与内存探针
│   └── GuluguluEngineHost/    # 常驻守护进程 gulugulu-engine-host（Unix Domain Socket JSON-RPC + PTY 流桥接 + 同笼 OAuth 路由）
├── guest-image/engine/        # Debian Trixie Linux 6.12 arm64-16k 无头微内核构建流水线与 gulugulu-engined 五重 Namespace 编排器
├── desktop/                   # Electron + React 19 + TypeScript 工作台（WebContentsView 锁区内核、节点池与受控 mihomo 托管、Monaco、xterm.js）
├── Resources/                 # macOS 应用图标 (SVG / .icns) 与 Virtualization / Hardened Runtime Entitlements
├── scripts/                   # .dmg 自动化签名公证打包脚本 (package-dmg.sh)、mihomo 拉取脚本 (fetch-mihomo.sh) 与 Step 0.1–5.2 自动化验收套件
├── THIRD_PARTY_LICENSES       # 独立子进程内嵌 mihomo (GPL-3.0) 开源合规声明
├── .github/workflows/         # macOS arm64 GitHub Release 自动化签名、公证与资产发布流水线
└── docs/                      # 产品需求文档 (PRD v1.3)、敏捷开发计划 (PLAN) 与实机展示截图
```

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源发布。
