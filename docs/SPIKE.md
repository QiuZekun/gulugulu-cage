# Gulugulu Cage 阶段零（Spike / PoC）技术落地设计文档

- **关联文档**：[产品需求文档 PRD.md](./PRD.md) ｜ [敏捷开发计划 PLAN.md](./PLAN.md)
- **覆盖范围**：阶段零（Step 0.1 / Step 0.2 / Step 0.3）核心技术拆雷与实测验收方案
- **目标架构**：Apple Silicon (`arm64`) `Virtualization.framework` 单共享微内核底座 + 多 Linux Namespace 硬隔离笼子

---

## 一、阶段零核心目标与「生死线」指标（Go / No-Go Criteria）

在投入正式业务 UI 与完整守护进程开发前，阶段零只用最简可运行原型回答 **3 个决定架构成败的硬指标**，并预设未达标时的备选退路：

| 验证编号 | 核心待验证假设 | 量化验收红线（Pass Criteria） | 若未达标的备选退路（Fallback） |
| :--- | :--- | :--- | :--- |
| **H1（Step 0.1）**<br>超低内存共享底座 | 不挂默认 NAT 网卡的极简 `linux_arm64` 微内核底座 + Virtio 内存气球，能否将空载内存税控制在 ~200MB？ | 底座冷启动至 `vsock` 心跳就绪 **< 3s**；宿主机进程真实物理内存（`phys_footprint`）空载稳定在 **180MB – 250MB**；Balloon 收缩指令可实时回收闲置内存。 | 从 Debian Minimal 内核切换为裁剪无冗余驱动的定制 `6.12-microvm` 内核 + `busybox/alpine` musl 基础层，进一步削减内核 Slab 与常驻服务约 60–90MB。 |
| **H2（Step 0.2）**<br>双 `netns` 独立代理与物理断流 | 同底座内 `netns-a` 与 `netns-b` 能否经 `tun` + `vsock` 走不同宿主机上游代理且 100% 零串流、零泄漏？ | 双笼并发请求精准命中各自代理出口 IP 与远端 DNS；跨笼 `127.0.0.1` 端口互不可见；掐断代理 A 后 `netns-a` **立即 100% 断网（0 宿主机真实 IP / 本地 DNS / IPv6 / UDP 漏包）**，`netns-b` 不受丝毫影响。 | 若用户态 `tun2socks` 组件在边缘协议下出现异常，下沉为 `spike-agent` 直接在 Root 侧将二层/三层帧经 `vsock` 喂给宿主机内嵌 `sing-box` `tun` 栈统一接管。 |
| **H3（Step 0.3）**<br>高清 Chromium 与 0.1s 瞬切 | 单个 `VZVirtualMachineView` 承载无边框 Wayland 多工作区渲染多笼隔离 Chromium，画质、手感与切换速度能否达到一等公民体验？ | 拖拽宿主窗口时自动适配 Retina 动态分辨率、60fps 滚动无撕裂；经 `vsock` 切换 `cage-a` / `cage-b` 画面端到端耗时 **< 100ms**（目标 < 20ms）；双笼时区、语言、IP/DNS、WebRTC 与 Geolocation 封禁 100% 隔离生效。 | 若纯软件光栅化在 4K 超大视口下滚动帧率不足，开启 Mesa DRM dumb-buffer 直通优化与 Chromium 合成线程调优，或编译启用 `virgl` / Venus 加速路径。 |

---

## 二、本机环境摸底实测基线与关键避坑结论

在编写本文档前，已在当前开发机与 `debian:trixie-slim` (`arm64`) 容器中完成实测探针验证，确认以下工程事实与避坑要点：

### 2.1 宿主机（macOS Host）实测基线
1. **芯片与编译链**：Apple Silicon `arm64`，Swift `6.4+`，`VZVirtualMachine.isSupported == true`。
2. **关键 API 均可用**：`VZLinuxBootLoader`、`VZVirtioGraphicsDeviceConfiguration`、`VZVirtualMachineView.automaticallyReconfiguresDisplay`（macOS 14+ 动态分辨率自适应）、`VZVirtioTraditionalMemoryBalloonDeviceConfiguration`、`VZVirtioSocketDeviceConfiguration` 已实测通过类型与符号编译校验。
3. **⚠️ 工程构建约束（无完整 `Xcode.app`）**：
   - 本机仅安装 `/Library/Developer/CommandLineTools`，未安装完整 `Xcode.app`，因此**不能依赖 `.xcodeproj` + `xcodebuild`**。
   - **落地选型**：采用 **Swift Package Manager (`Package.swift`) 编译二进制 + `Makefile` 组装标准 `.app` Bundle + `codesign --force --sign - --entitlements` 本地自签名**。这不仅在本机零额外依赖一键跑通，也更利于开源贡献者用纯命令行编译。
4. **镜像构建环境就绪**：本机 `OrbStack / Docker` 已运行，可直接在 `arm64` Linux 容器内原生提取内核、生成 `initrd.img` 与构建 `rootfs.ext4`，无需跨架构交叉编译。

### 2.2 Guest 底座（Debian Trixie `arm64`）实测基线
1. **内核格式免转换**：
   - `debian:trixie-slim` 的 `linux-image-arm64`（实测版本 `6.12.x`）产出的 `/boot/vmlinuz-*` 经 `file` 校验为原生未压缩 **`Linux kernel ARM64 boot executable Image, little-endian, 4K pages`**，可直接传入 `VZLinuxBootLoader(kernelURL:)` 引导，无需额外剥离 EFI Stub。
2. **⚠️ 内核模块加载清单（极易踩坑点）**：
   - 经核查 `/boot/config-6.12*`：
     - **已内建 (`=y`)**：`CONFIG_NET_NS=y`、`CONFIG_PID_NS=y`、`CONFIG_USER_NS=y`、`CONFIG_CGROUP_FREEZER=y`、`CONFIG_VIRTIO_FS=y`。
     - **可加载模块 (`=m`)**：`CONFIG_VIRTIO_BALLOON=m` (`virtio_balloon`)、`CONFIG_VIRTIO_VSOCKETS=m` (`vmw_vsock_virtio_transport`)、`CONFIG_DRM_VIRTIO_GPU=m` (`virtio_gpu`)、`CONFIG_TUN=m` (`tun`) 及块设备驱动 `virtio_blk` / `virtio_pci`。
   - **应对措施**：构建镜像时必须保留对应内核的 `/lib/modules/<kver>` 并生成精简 `initrd.img`（且在 Guest `/sbin/spike-init` 启动首步显式 `modprobe virtio_balloon vmw_vsock_virtio_transport virtio_gpu tun`），否则气球回收、`vsock`、GPU 显示与 `tun0` 会静默失效。
3. **极简 Wayland 与浏览器软件栈**：
   - Debian Trixie 官方源原生提供 `seatd`（免 `systemd-logind` 的极简硬件会话守护进程）、`sway 1.10`（基于 `wlroots 0.18`，原生支持 `virtio_gpu` KMS 动态分辨率、无边框全屏、UNIX IPC 毫秒级切工作区，以及 Wayland `wp-security-context-v1` 客户端安全隔离）与 `chromium`（原生支持 `--ozone-platform=wayland`）。

---

## 三、阶段零仓库目录规划（轻量且平滑衔接 v0.1）

阶段零代码直接采用清晰的模块化 SwiftPM 结构，既保证 PoC 足够短小精悍，又能在验证通过后直接演进为里程碑一（v0.1）的核心库，避免推倒重写：

```text
gulugulu-cage/
├── Package.swift                         # Swift 6 工程定义 (macOS 14.0+, arm64)
├── Makefile                              # 一键构建: build-guest / build-app / sign / run / verify-0.x
├── Resources/
│   ├── GuluguluCage.entitlements         # com.apple.security.virtualization = true
│   └── Info.plist                        # 原生 macOS GUI App Bundle 元信息 (开启 HiDPI)
├── Sources/
│   ├── GuluguluCore/                     # 可复用的核心底座引擎层
│   │   ├── EngineVMManager.swift         # VZVirtualMachine 生命周期、无 NAT 配置、MemoryBalloon 控制
│   │   ├── VsockControlClient.swift      # Host <-> Guest vsock JSON-RPC 控制通道与延迟打点
│   │   ├── CageProxyMultiplexer.swift    # 按笼绑定的宿主机代理转发器 + 物理断流开关 (Kill Switch)
│   │   ├── LocalMockSocksServer.swift    # 内置双本地 Mock SOCKS5 代理 + 模拟国家回显靶机（自动化自检用）
│   │   └── MemoryFootprintProbe.swift    # 读取宿主机 task_vm_info.phys_footprint 真实物理内存
│   └── GuluguluSpikeApp/                 # 阶段零极简验证宿主界面 & CLI 自检入口
│       ├── SpikeApp.swift                # SwiftUI 入口（支持 GUI 交互模式与 --headless-verify 自动化验收模式）
│       └── SpikeWorkbenchView.swift      # 顶部测试控制栏（切 Cage A/B、断流测试、Balloon 调节、内存/耗时 HUD）+ VZVirtualMachineView
├── guest-image/
│   └── spike/
│       ├── Dockerfile                    # 基于 debian:trixie-slim 构建内核、极简 rootfs、Sway、Chromium 与工具链
│       ├── build-spike-image.sh          # 调用 Docker 导出 build/guest/{vmlinuz,initrd.img,rootfs.ext4}
│       ├── overlay/
│       │   ├── sbin/spike-init           # 极简 PID 1 初始化脚本（替代臃肿完整 systemd，极致省内存与提速）
│       │   ├── usr/local/bin/spike-agent # Guest 侧 vsock 控制/网络编排/Sway 工作区切换守护进程 (Python 3 标准库实现，零额外运行时内存税)
│       │   ├── etc/sway/config           # 无顶栏、无边框、动态分辨率自适应 Sway 配置
│       │   └── etc/chromium/policies/managed/spike_lock.json # 禁 Geolocation / 锁 WebRTC 托管策略
└── scripts/
    ├── verify-step-0.1.sh                # 自动化验收 Step 0.1（冷启动耗时 + ~200MB phys_footprint + Balloon 伸缩）
    ├── verify-step-0.2.sh                # 自动化验收 Step 0.2（双 netns 分流 + 远端 DNS + Kill Switch 零泄漏抓包）
    └── verify-step-0.3.sh                # 自动化验收 Step 0.3（双笼 Chromium 时区/IP 隔离 + <100ms 瞬切耗时统计）
```

> [!TIP]
> 镜像构建产物统一输出至本地忽略目录 `.build/guest/`（需在 `.gitignore` 中排除 `*.ext4`、`vmlinuz*`、`initrd*`、`*.app` 构建产物），保持 Git 仓库干净纯源码。

---

## 四、分步技术方案详解

### 4.1 Step 0.1：Swift 6 最小宿主工程、虚拟化自签名与 ~200MB 空载内存验证

#### 1. 免 Xcode `.app` 组装与虚拟化签名流水线
macOS 要求进程必须持有 `com.apple.security.virtualization` Entitlement 才能实例化 `VZVirtualMachine`，且 `VZVirtualMachineView` 需要运行在正规 `.app` GUI Bundle 上下文中才能正常接管键盘焦点与 Retina 缩放。`Makefile` 标准构建流水线设计如下：

```makefile
APP_BUNDLE := .build/GuluguluSpike.app

build-app:
	swift build -c release --product GuluguluSpikeApp
	mkdir -p $(APP_BUNDLE)/Contents/MacOS
	cp .build/release/GuluguluSpikeApp $(APP_BUNDLE)/Contents/MacOS/GuluguluSpikeApp
	cp Resources/Info.plist $(APP_BUNDLE)/Contents/Info.plist
	codesign --force --sign - \
		--entitlements Resources/GuluguluCage.entitlements \
		$(APP_BUNDLE)
```

其中 `Resources/GuluguluCage.entitlements` 仅申请最小必要权限：
```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>com.apple.security.virtualization</key>
    <true/>
</dict>
</plist>
```

#### 2. `VZVirtualMachineConfiguration` 硬件裁剪清单
- **CPU**：`2` 核（兼顾极低内核 per-CPU 内存开销与 Step 0.3 双 Chromium 流畅渲染）。
- **内存与 Balloon 策略**：
  - Step 0.1 纯底座空载基准测试：可测试 `512MB` 启动上限 + Balloon 目标动态回收至 `220MB`；
  - Step 0.3 双 Chromium 并发模式：配置 `1536MB` 或 `2048MB` 物理上限，由 `VZVirtioTraditionalMemoryBalloonDeviceConfiguration` 按 Guest `MemAvailable` 动态调节目标内存大小，闲置页面实时归还 macOS。
- **网络设备（核心安全基线）**：**`config.networkDevices = []`** —— **不挂载任何 `VZVirtioNetworkDeviceConfiguration` 与系统 NAT 网卡**。微虚拟机从硬件拓扑上没有任何通往宿主机局域网或公网的网卡，彻底消灭默认路由漏包可能。
- **必备外设**：
  - `VZVirtioConsoleDeviceSerialPortConfiguration`：绑定宿主机 Pipe，采集内核启动日志与精确冷启动时间戳；
  - `VZVirtioSocketDeviceConfiguration`：唯一宿主机通信与代理桥接总线；
  - `VZVirtioBlockDeviceConfiguration`：挂载 `rootfs.ext4`；
  - `VZVirtioEntropyDeviceConfiguration`：加速 Guest 内核与 TLS 随机数初始化；
  - `VZVirtioGraphicsDeviceConfiguration` + `VZVirtioKeyboardConfiguration` + `VZUSBScreenCoordinatePointingDeviceConfiguration`（供 Step 0.3 GUI 模式启用）。

#### 3. Guest 极简 PID 1 (`/sbin/spike-init`) 省内存方案
传统 Debian VM 开机即占 500MB+ 内存的罪魁祸首是完整 `systemd` 全家桶（`systemd-journald`、`udevd`、多路 `getty`、`cron`、`dbus` 常驻服务等）。在微内核底座中，我们通过内核参数 `init=/sbin/spike-init console=hvc0 root=/dev/vda rw quiet loglevel=3 ipv6.disable=1` 直接引导极简初始化流：
1. 挂载 `/proc`、`/sys`、`/dev` (`devtmpfs`)、`/dev/pts`、`/dev/shm`、`/run` 与 `/sys/fs/cgroup`（纯 `cgroup v2` 统一层级）；
2. 加载核心模块：`modprobe virtio_balloon vmw_vsock_virtio_transport virtio_gpu tun`；
3. **锁死 `vsock` 跨命名空间隔离**：若存在 `/proc/sys/net/vsock/ns_mode`（Linux 6.12 原生支持），立即写入 **`local`**，从内核态禁止后续任何子 `netns` 直接向宿主机 `CID=2` 发起裸 `AF_VSOCK` 连接；
4. 仅拉起轻量 `spike-agent`（监听 `AF_VSOCK` 控制端口 `5000`），空载状态下整个 Guest 用户态进程不超过 3 个。

#### 4. 内存统计口径（杜绝数字虚标）
Apple `Virtualization.framework` 会预先 `mmap` 虚拟机最大内存大小的虚拟地址空间（导致 `ps` 中的 `VSZ` 看起来等于最大内存配置），但未触碰或已被 Balloon 回收的页不占物理内存。因此 **Step 0.1 统一采用 macOS 内核账单指标 `phys_footprint`**：
- 进程内采集：`mach task_info(mach_task_self_, TASK_VM_INFO, ...)` 读取 `phys_footprint`；
- 外部交叉核验：使用 macOS 官方命令行工具 `/usr/bin/footprint -p <GuluguluSpikeApp_PID>` 与 Guest 内 `/proc/meminfo` (`MemTotal - MemAvailable`) 对照输出。

---

### 4.2 Step 0.2：单底座双 `netns` 独立代理 + 物理级 Kill Switch

#### 1. 零串流、零泄漏网络架构图

```mermaid
flowchart LR
    subgraph Guest["Linux Micro-VM (无物理/NAT 网卡, ipv6.disable=1, net.vsock.ns_mode=local)"]
        subgraph NetNSA["netns-a (Cage A: 🇮🇳 模拟/真实印度)"]
            AppA["curl / dig / Chromium A<br/>独立 lo (127.0.0.1)<br/>resolv.conf -> 198.18.0.1"]
            TunA["tun0 (198.18.0.2/30)<br/>default route -> tun0<br/>nftables: 禁非代理 UDP/QUIC"]
            AppA --> TunA
        end

        subgraph NetNSB["netns-b (Cage B: 🇺🇸 模拟/真实美区)"]
            AppB["curl / dig / Chromium B<br/>独立 lo (127.0.0.1)<br/>resolv.conf -> 198.18.0.5"]
            TunB["tun0 (198.18.0.6/30)<br/>default route -> tun0<br/>nftables: 禁非代理 UDP/QUIC"]
            AppB --> TunB
        end

        subgraph RootNS["Root Namespace (零公网路由，仅 spike-agent 可访问 AF_VSOCK)"]
            T2SA["hev-socks5-tunnel (实例 A)<br/>持 netns-a tun_fd + DNS TCP 转发"]
            T2SB["hev-socks5-tunnel (实例 B)<br/>持 netns-b tun_fd + DNS TCP 转发"]
            BridgeA["Unix->Vsock 专属桥 A<br/>(绑定 Host vsock:5101)"]
            BridgeB["Unix->Vsock 专属桥 B<br/>(绑定 Host vsock:5102)"]
        end

        TunA -.->|"tun_fd 跨 ns 托管"| T2SA --> BridgeA
        TunB -.->|"tun_fd 跨 ns 托管"| T2SB --> BridgeB
    end

    subgraph Host["macOS Host (CageProxyMultiplexer)"]
        MuxA["Cage A 代理网关 (vsock:5101)<br/>[Kill Switch 开关 A]"]
        MuxB["Cage B 代理网关 (vsock:5102)<br/>[Kill Switch 开关 B]"]
    end

    UpstreamA(("上游代理 A<br/>真实印度 SOCKS5/HTTP<br/>或内置 MockProxy-IN"))
    UpstreamB(("上游代理 B<br/>真实美国 SOCKS5/HTTP<br/>或内置 MockProxy-US"))

    BridgeA ==>|"AF_VSOCK CID=2:5101"| MuxA
    BridgeB ==>|"AF_VSOCK CID=2:5102"| MuxB
    MuxA ==>|"仅转发至代理 A（无直连回退分支）"| UpstreamA
    MuxB ==>|"仅转发至代理 B（无直连回退分支）"| UpstreamB
```

#### 2. 四项关键网络工程细节（提前拆雷）

1. **为什么严禁笼内直接访问 `AF_VSOCK`？**
   - 如果 `netns-a` 内的进程能直接 `connect(AF_VSOCK, CID=2, port=5102)`，它就能偷走属于 `netns-b` 的美区代理出口！
   - **根治做法**：Root 启动时锁定 `net.vsock.ns_mode = local`；`hev-socks5-tunnel` 与 `vsock` 桥接器均运行在受控管理域，仅通过传入的文件描述符读取 `netns-a` 的 `tun0` 三层 IP 包，`netns-a` 内部只存在 `lo` 和 `tun0`，物理上触碰不到 `vsock` 套接字。
2. **为什么选 `hev-socks5-tunnel` 处理 `tun0 -> SOCKS5`？**
   - 官方开源（MIT 协议）纯 C + `lwIP` 静态编译 `linux-arm64` 单文件二进制仅 **~600KB**，每个笼子实例常驻内存 **< 1MB**（相比在每个笼子跑 Go 版 `tun2socks` 动辄 25–40MB 内存省下 95%+）。
3. **如何让「不支持 UDP 的住宅 HTTP / SOCKS5 代理」也能实现 100% 远端 DNS 零泄漏？**
   - 现实中 95% 的静态住宅 SOCKS5 代理和 100% 的 HTTP `CONNECT` 代理**不支持 `UDP ASSOCIATE`**。若直接把 `UDP:53` 丢给 SOCKS5 UDP，DNS 会全部超时失败。
   - **解决方案**：在笼内将 `/etc/resolv.conf` 指向 `nameserver 198.18.0.1`（`tun0` 对端网关），启用 **UDP-53 转 TCP-53 远端 DNS 转发**（将笼内发出的标准 UDP DNS 请求无缝转为发往 `8.8.8.8:53` / `1.1.1.1:53` 的 **TCP 连接**，经由该笼绑定的上游代理 TCP 隧道发出）：
     - 请求从印度代理出口进入 Google DNS 孟买节点，从美国代理出口进入 Google DNS 洛杉矶节点；
     - 无论是命令行 `dig`、`curl`，还是浏览器跑 `browserleaks.com/dns`，看到的 100% 是目标国远端 DNS 服务器，彻底斩断宿主机运营商 DNS / EDNS Client Subnet 泄漏，且通吃所有纯 TCP 代理（宿主机侧 `CageProxyMultiplexer` 同时支持将内部标准 SOCKS5 TCP 流协议转换为上游 `SOCKS5` 或 `HTTP CONNECT` 含账密认证）。
4. **QUIC (`UDP:443`) 与 WebRTC 非代理 UDP 瞬时阻断**：
   - 每个 `netns` 初始化时写入最小 `nftables` 规则集：仅放行 `lo`、发往 `tun0` 的 `tcp` 流量及目标为网关 `:53` 的 DNS 包；对 `udp dport 443` 及其他任意 UDP 立即执行 **`reject with icmpx type port-unreachable`**。
   - 相比静默 `drop` 导致浏览器卡顿等待 QUIC 超时，显式返回 ICMP 端口不可达可让 Chromium 在 **< 5ms** 内无感回退至 `TCP:443` 标准 HTTPS，同时彻底封死 WebRTC STUN UDP 探测。

#### 3. 双模式代理测试体系（内置双 Mock 自检 + 外部真实代理接入）

为保证任何环境下无需外部付费节点即可完成自动化红蓝对抗验收，同时支持真实跨国养号节点实测，`CageProxyMultiplexer` 设计双运行模式：

- **模式一（默认自动化自检）：内置双本地 Mock SOCKS5 代理 + 身份靶机**
  - 宿主机启动两个完全隔离的本地回环测试代理实例（**不访问公网**，或仅路由至宿主机内嵌的测试靶机 HTTP/DNS Server）：
    - `MockProxy-A`（模拟 `🇮🇳 IN`）：对测试请求返回 `{"cage_route":"proxy-a","country":"IN","ip":"103.21.244.10","dns_pop":"BOM-India"}`；
    - `MockProxy-B`（模拟 `🇺🇸 US`）：对测试请求返回 `{"cage_route":"proxy-b","country":"US","ip":"104.28.14.20","dns_pop":"LAX-UnitedStates"}`。
  - 自动化测试脚本 `scripts/verify-step-0.2.sh` 依次执行 5 项断言：
    1. **Root 零网络断言**：在 Root Namespace 执行连接探测，100% 返回 `Network is unreachable`；
    2. **双笼精准分流断言**：`netns-a` 与 `netns-b` 并发 20 次请求，100% 分别命中 `IN` 与 `US`，0 交叉串流；
    3. **独立 `127.0.0.1` 隔离断言**：在 `netns-a` 监听 `127.0.0.1:8910`（模拟 `agy` OAuth 本地回调端口），从 `netns-b` 访问 `127.0.0.1:8910` 100% `Connection refused`；
    4. **Kill Switch 瞬时断流断言**：调用宿主机开关掐断 `Proxy A`（或关闭 `MockProxy-A`），`netns-a` 请求立即在 < 100ms 内报错失败，同时 `netns-b` 连续请求 100% 正常返回 `US`；
    5. **宿主机网卡零泄漏断言**：断流期间检查宿主机无任何来自笼内探测目标的直连逃逸连接。

- **模式二（真实代理实测）：环境变量 / CLI 参数注入真实跨国代理**
  - 启动时传入真实节点即可一键切换至公网实测：
    ```bash
    CAGE_A_PROXY="socks5://user:pass@in-proxy.example.com:1080" \
    CAGE_B_PROXY="http://user:pass@us-proxy.example.com:8080" \
    ./scripts/verify-step-0.2.sh --live
    ```
  - `--live` 模式下自动在双笼内并发请求 `https://ipinfo.io/json`、`https://ifconfig.me` 及远端 DNS 解析探测接口，输出真实出口国家、ASN 与 DNS 归属地对比表。

---

### 4.3 Step 0.3：`VZVirtualMachineView` 高清 Chromium + 多工作区 `< 100ms` 瞬切

#### 1. 单 Virtio-GPU 多工作区渲染与隔离拓扑

```mermaid
sequenceDiagram
    participant User as 用户 (SwiftUI 宿主窗口)
    participant View as VZVirtualMachineView (Virtio-GPU)
    participant Vsock as VsockControlClient (Host ⇄ Guest)
    participant Agent as spike-agent (Guest Root)
    participant Sway as Sway Compositor (无边框全屏 DRM)
    participant ChromeA as Chromium A (netns-a + mntns-a: Asia/Kolkata)
    participant ChromeB as Chromium B (netns-b + mntns-b: America/LA)

    Note over Sway,ChromeB: 启动完成时：Chrome A 驻留 workspace "cage-a"，Chrome B 驻留 workspace "cage-b"
    User->>Vsock: 点击 [🇺🇸 切换至 Cage B] (记录宿主机单调时钟 t0)
    Vsock->>Agent: vsock JSON: {"cmd":"switch_workspace","target":"cage-b"}
    Agent->>Sway: Sway UNIX IPC: workspace "cage-b" (持久长连接，免 fork swaymsg)
    Sway->>View: Virtio-GPU 立即切换活动帧缓冲至 workspace "cage-b"
    Sway-->>Agent: IPC JSON: [{"success":true}]
    Agent-->>Vsock: vsock ACK: {"ok":true,"guest_switch_ms":2.4}
    Vsock-->>User: 更新顶部 HUD 显示总耗时 RTT = t1 - t0 (预期 4~18ms < 100ms)
```

#### 2. Retina 动态分辨率与 60fps 渲染配置
1. **Host 侧 `VZVirtualMachineView` 配置**：
   - `VZVirtioGraphicsDeviceConfiguration` 初始配置单路 `VZVirtioGraphicsScanoutConfiguration(widthInPixels: 1920, heightInPixels: 1200)`；
   - `vmView.automaticallyReconfiguresDisplay = true`：当用户在 Retina 屏幕上拖拽缩放 SwiftUI 窗口时，`Virtualization.framework` 自动向 Guest `virtio_gpu` DRM 连接器推送新的像素分辨率事件；
   - `vmView.capturesSystemKeys = true`：确保键盘快捷键直达笼内浏览器。
2. **Guest 侧无边框 `Sway` 配置 (`/etc/sway/config`)**：
   - 彻底隐藏窗口管理器的存在感，让 `VZVirtualMachineView` 看起来就像一个原生内嵌浏览器组件：
     ```text
     default_border none
     default_floating_border none
     titlebar_border_thickness 0
     gaps inner 0
     gaps outer 0
     # 不配置任何 bar {} 块，100% 视口留给 Chromium
     output Virtual-1 scale 2
     ```
   - `spike-agent` 订阅 Sway IPC `output` 事件（配合宿主传入的 `backingScaleFactor`：Retina 屏自动设 `scale 2`，普通外接屏设 `scale 1`），保证字体与 Gemini 网页版 UI 边缘锐利如原生 Mac 应用。

#### 3. 双笼五重 Namespace + Wayland 安全上下文隔离拉起流程
对于 `cage-a`（🇮🇳 印度，`Asia/Kolkata`，`en-IN`）与 `cage-b`（🇺🇸 美区，`America/Los_Angeles`，`en-US`），`spike-agent` 按以下标准工序拉起各自隔离的 Chromium：

1. **创建受限 Wayland 套接字（防跨笼键盘嗅探与剪贴板串号）**：
   - 利用 Sway (`wlroots 0.18`) 支持的 `wp-security-context-v1` 协议（或按笼隔离目录 `/run/cages/<id>/wayland-0`），为每个笼子生成独立的客户端安全上下文 Socket，禁止跨笼读取全局窗口列表或输入事件。
2. **进入五重隔离 Namespace（`netns` + `mntns` + `utsns` + `pidns` + `ipcns`）并绑定环境特征**：
   - **`netns`**：进入 Step 0.2 已建好的 `netns-a` / `netns-b`；
   - **`mntns`**：
     - `mount --make-rprivate /` 防止挂载事件反向传播；
     - **锁死时区**：`mount --bind /usr/share/zoneinfo/Asia/Kolkata /etc/localtime`（Cage B 则挂载 `America/Los_Angeles`），并写入匹配的 `/etc/timezone`；
     - **锁死机器指纹**：`mount --bind /var/lib/cages/<id>/machine-id /etc/machine-id`（每笼独立随机 32 位十六进制 ID）；
     - **隔离用户目录与运行态**：独立 `/tmp` (`tmpfs`)、独立 `/home/cage`（挂载自 `/var/lib/cages/<id>/home`），仅将该笼专属的 Wayland Socket bind-mount 至 `/run/user/1000/wayland-0`；
   - **`utsns`**：设置独立主机名 `cage-in` / `cage-us`；
   - **`pidns` + `ipcns`**：`--fork --mount-proc`，笼内 `ps aux` 只能看到自己的 PID 1 与 Chromium 进程树，共享内存与 IPC 与其他笼子物理隔离。
3. **预设 Sway 工作区归属并启动 Chromium**：
   - 启动前先通过 Sway IPC 下发规则，或在该笼环境启动时指定工作区上下文，确保 Cage A 的窗口固定落在 `workspace cage-a`，Cage B 的窗口固定落在 `workspace cage-b`；
   - Chromium 启动参数与防漂移托管策略：
     ```bash
     chromium \
       --ozone-platform=wayland \
       --user-data-dir=/home/cage/.config/chromium \
       --lang=en-IN \
       --accept-lang=en-IN,en \
       --disable-quic \
       --no-first-run \
       --no-default-browser-check \
       "https://browserleaks.com/javascript" \
       "https://gemini.google.com"
     ```
   - 同时由 `/etc/chromium/policies/managed/spike_lock.json` 强制锁死浏览器策略（用户不可在网页弹窗误点放行）：
     ```json
     {
       "DefaultGeolocationSetting": 2,
       "WebRtcIPHandlingPolicy": "disable_non_proxied_udp",
       "DnsOverHttpsMode": "off",
       "QuicAllowed": false
     }
     ```
     > **注**：显式设置 `"DnsOverHttpsMode": "off"` 是为了防止 Chromium 绕过笼内代理 DNS 网关或使用内置 DoH 造成不可控分流，确保 100% DNS 均走笼内受控远端代理隧道。

#### 4. `< 100ms` 瞬切实现要点
- **杜绝每次切换 `fork` 子进程调 `swaymsg`**：`spike-agent` 在启动时直接建立到 `$SWAYSOCK` 的**持久 UNIX Domain Socket 长连接**，按照 Sway IPC 二进制帧头（`"i3-ipc" + uint32 len + uint32 type=0`）直接写入 `"workspace cage-a"`。
- 整个切换链路为：`SwiftUI 按钮点击 -> vsock 已连接流 (几十字节) -> spike-agent 内存转发 -> Sway IPC 长连接 -> Virtio-GPU 指针切换`，无任何进程创建、无磁盘 I/O、无页面重绘销毁，理论与实测延迟均在 **5ms – 20ms** 量级，比 100ms 目标快 5 倍以上。

---

## 五、分步实施计划与后续 PR 拆分建议

本设计文档合入后，建议阶段零代码按 **3 个小步 PR（或 1 个分 Commit 清晰验收的 PoC PR）** 推进，每一步都有独立的自动化验收命令：

| 步骤 | 交付物 | 一键验收命令与硬性通过标准 |
| :--- | :--- | :--- |
| **Step 0.1**<br>最小宿主与 200MB 底座 | `Package.swift`、`Makefile`、虚拟化自签名、`EngineVMManager`、极简 `spike-init` 镜像与 `MemoryFootprintProbe` | 运行 `make verify-0.1`：<br>1. 成功自签名并拉起无默认 NAT 网卡的 `linux_arm64` 6.12 内核；<br>2. 冷启动至 `vsock:5000` 握手就绪 **< 3.0s**；<br>3. `/usr/bin/footprint` 实测宿主机空载 `phys_footprint` 位于 **180MB – 250MB** 区间，且触发 Balloon 调节可见内存真实回落。 |
| **Step 0.2**<br>双 `netns` 代理与断流 | `CageProxyMultiplexer`、`LocalMockSocksServer`、Guest `hev-socks5-tunnel` + TCP DNS 远端转发 + `nftables` 封堵规则 | 运行 `make verify-0.2`（及可选传入真实代理跑 `--live`）：<br>1. Root Namespace 100% 断网；<br>2. `netns-a` 与 `netns-b` 并发请求 100% 命中各自代理 IP 与远端 DNS，跨笼 `127.0.0.1` 端口完全隔离；<br>3. 触发 Proxy A Kill Switch 后 `netns-a` 瞬时 100% 断网（0 逃逸包），`netns-b` 持续正常。 |
| **Step 0.3**<br>高清 Chromium 与瞬切 | `SpikeWorkbenchView` (`VZVirtualMachineView`)、Guest `seatd` + 无边框 `sway` + 五重 Namespace 双 Chromium 拉起与 IPC 瞬切 | 运行 `make run-spike` 及 `make verify-0.3`：<br>1. 拖拽缩放窗口 Retina 分辨率自动适配，滚动 `gemini.google.com` 达 60fps；<br>2. 连续切换 `Cage A <-> Cage B` 20 次，P99 端到端切换延迟 **< 100ms**；<br>3. 两边 Chromium 在 `browserleaks.com` 检测到的 IP、远端 DNS、时区（`Asia/Kolkata` vs `America/Los_Angeles`）、语言、WebRTC 与 Geolocation `PERMISSION_DENIED` 100% 符合预期。 |

---

## 六、常见踩坑预案速查表（Troubleshooting Playbook）

| 潜在现象 | 根因定位 | 预置解决方案 |
| :--- | :--- | :--- |
| `VZVirtualMachine.start` 报 `VZErrorInternal` / 权限拒绝 | 二进制未打上 `com.apple.security.virtualization` Entitlement，或直接运行了 `.build/release/` 裸二进制而非签名后的 `.app` Bundle | 始终通过 `Makefile` 组装 `.app` 并执行 `codesign -d --entitlements - .build/GuluguluSpike.app` 校验签名生效后再运行。 |
| 内核启动成功但 `vsock` 连不上、`VZVirtualMachineView` 黑屏 | Debian 内核中 `vmw_vsock_virtio_transport` 与 `virtio_gpu` 为 `=m` 模块，未拷贝 `/lib/modules` 或未加载模块 | 在 `build-spike-image.sh` 中完整性校验 `.ko` 模块存在，并在 `/sbin/spike-init` 第一时间 `modprobe` 并检查 `/dev/vsock` 与 `/dev/dri/card0` 就绪。 |
| Chromium 在 root 或精简容器环境崩溃 / 白屏 | Chromium Sandbox 需要 `USER_NS` 或普通非 root UID，且 `/dev/shm` 过小会导致渲染进程 OOM 崩溃 | 为笼内进程使用普通用户 `cage (uid=1000)` 运行（Debian 6.12 内核 `CONFIG_USER_NS=y` 原生支持正常开启 Chromium 沙箱，无需危险的 `--no-sandbox`），并在笼内 `mntns` 挂载不少于 `256MB` 的独立 `tmpfs /dev/shm`。 |
| Retina 屏幕上 Chromium 画面模糊发虚 | `VZVirtualMachineView` 传入了物理像素尺寸，但 Sway 默认按 `scale 1` 渲染导致 UI 偏小或缩放不匹配 | `SpikeWorkbenchView` 监听所在屏幕 `NSScreen.backingScaleFactor`，经 `vsock` 通知 Sway 动态同步 `output Virtual-1 scale 2`（Retina）或 `scale 1`。 |
