#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_BUNDLE="${REPO_ROOT}/.build/GuluguluSpike.app"
APP_BIN="${APP_BUNDLE}/Contents/MacOS/GuluguluSpikeApp"
GUEST_DIR="${REPO_ROOT}/.build/guest"
ROOTFS_PATH="${GUEST_DIR}/rootfs.ext4"

LIVE_MODE=0
EXTRA_ARGS=()
for arg in "$@"; do
    if [[ "${arg}" == "--live" ]]; then
        LIVE_MODE=1
    fi
    EXTRA_ARGS+=("${arg}")
done

if [[ ! -x "${APP_BIN}" ]]; then
    echo "ERROR: Signed app binary not found at ${APP_BIN}. Run 'make build-app' first." >&2
    exit 1
fi

for artifact in "${GUEST_DIR}/vmlinuz" "${GUEST_DIR}/initrd.img" "${ROOTFS_PATH}"; do
    if [[ ! -f "${artifact}" ]]; then
        echo "ERROR: Missing guest artifact ${artifact}. Run 'make build-guest' first." >&2
        exit 1
    fi
done

if [[ "${LIVE_MODE}" -eq 1 ]]; then
    if [[ -z "${CAGE_A_PROXY:-}" || -z "${CAGE_B_PROXY:-}" ]]; then
        echo "ERROR: --live mode requires CAGE_A_PROXY and CAGE_B_PROXY environment variables." >&2
        echo "Example:" >&2
        echo "  CAGE_A_PROXY='socks5://user:pass@in-proxy.example.com:1080' \\" >&2
        echo "  CAGE_B_PROXY='http://user:pass@us-proxy.example.com:8080' \\" >&2
        echo "  ./scripts/verify-step-0.3.sh --live" >&2
        exit 1
    fi
fi

echo "======================================================================"
if [[ "${LIVE_MODE}" -eq 1 ]]; then
    echo " Gulugulu Cage - Step 0.3 Automated Verification (LIVE PROXY MODE)"
else
    echo " Gulugulu Cage - Step 0.3 Automated Verification (OFFLINE SELF-TEST MODE)"
fi
echo "======================================================================"

echo "==> [1/5] Verifying .app bundle signature & virtualization entitlement..."
codesign --verify --strict "${APP_BUNDLE}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${APP_BUNDLE}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${APP_BUNDLE}" >&2
    exit 1
fi
echo "    PASS: com.apple.security.virtualization entitlement verified."

WORK_DIR="$(mktemp -d)"
APP_PID=""
cleanup() {
    if [[ -n "${APP_PID}" ]] && kill -0 "${APP_PID}" 2>/dev/null; then
        kill "${APP_PID}" 2>/dev/null || true
        wait "${APP_PID}" 2>/dev/null || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

CKPT_DIR="${WORK_DIR}/checkpoints"
REPORT_JSON="${WORK_DIR}/report_03.json"
FP_JSON="${WORK_DIR}/fp_dual_chromium.json"
HOST_SOCK_TXT="${WORK_DIR}/host_sockets.txt"
VZ_SOCK_TXT="${WORK_DIR}/vz_sockets.txt"
mkdir -p "${CKPT_DIR}"

wait_for_file() {
    local target="$1"
    local timeout_iters="${2:-1800}" # 1800 * 0.05s = 90s
    local i=0
    while [[ ! -f "${target}" ]]; do
        if [[ -n "${APP_PID}" ]] && ! kill -0 "${APP_PID}" 2>/dev/null; then
            echo "FAIL: GuluguluSpikeApp exited prematurely before $(basename "${target}")" >&2
            wait "${APP_PID}" || true
            exit 1
        fi
        sleep 0.05
        i=$((i + 1))
        if (( i >= timeout_iters )); then
            echo "FAIL: Timed out waiting for checkpoint $(basename "${target}")" >&2
            exit 1
        fi
    done
}

extract_footprint_bytes_json() {
    local json_path="$1"
    python3 - "${json_path}" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    data = json.load(f)
procs = data.get("processes", [])
total = sum(int(p.get("footprint", 0)) for p in procs)
per = {p.get("name", "?"): round(int(p.get("footprint", 0)) / (1024 * 1024), 2) for p in procs}
print(json.dumps({"total_bytes": total, "total_mb": round(total / (1024 * 1024), 2), "processes_mb": per}))
PY
}

echo "==> [2/5] Launching 2048MB Virtio-GPU micro-VM + Sway + 5-NS Dual Chromium harness..."
"${APP_BIN}" \
    --headless-verify-0.3 \
    --repo-root "${REPO_ROOT}" \
    --checkpoint-dir "${CKPT_DIR}" \
    --report-json "${REPORT_JSON}" \
    "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}" &
APP_PID=$!

wait_for_file "${CKPT_DIR}/1_gui_verified.ready"
VZ_PID="$(lsof -t "${ROOTFS_PATH}" | tail -n 1)"
if [[ -z "${VZ_PID}" ]]; then
    echo "FAIL: Could not locate com.apple.Virtualization.VirtualMachine PID holding ${ROOTFS_PATH}" >&2
    exit 1
fi

echo "==> [3/5] Sampling dual-Chromium Host phys_footprint via /usr/bin/footprint (App PID=${APP_PID}, VZ PID=${VZ_PID})..."
/usr/bin/footprint --noCategories -p "${APP_PID}" -p "${VZ_PID}"
/usr/bin/footprint -j "${FP_JSON}" -p "${APP_PID}" -p "${VZ_PID}" >/dev/null
DUAL_FP_INFO="$(extract_footprint_bytes_json "${FP_JSON}")"

echo "==> [4/5] Auditing Host & Hypervisor open IP sockets (Zero-NAT leak audit)..."
lsof -nP -a -p "${APP_PID}" -i >"${HOST_SOCK_TXT}" 2>/dev/null || true
lsof -nP -a -p "${VZ_PID}" -i >"${VZ_SOCK_TXT}" 2>/dev/null || true
touch "${CKPT_DIR}/1_gui_verified.ack"

wait "${APP_PID}"
APP_PID=""

echo "==> [5/5] Evaluating Step 0.3 Go/No-Go assertions..."
python3 - "${REPORT_JSON}" "${DUAL_FP_INFO}" "${HOST_SOCK_TXT}" "${VZ_SOCK_TXT}" <<'PY'
import json
import re
import sys

report_path, fp_info_raw, host_sock_path, vz_sock_path = sys.argv[1:5]

with open(report_path, "r", encoding="utf-8") as f:
    rep = json.load(f)

fp_info = json.loads(fp_info_raw)

with open(host_sock_path, "r", encoding="utf-8") as f:
    host_socks = [ln.strip() for ln in f if ln.strip() and not ln.startswith("COMMAND")]

with open(vz_sock_path, "r", encoding="utf-8") as f:
    vz_socks = [ln.strip() for ln in f if ln.strip() and not ln.startswith("COMMAND")]

mode = rep["mode"]
errors: list[str] = []

# ----------------------------------------------------------------------
# 1. Zero-NAT, Virtio-GPU Retina Dynamic Scale & 5-Namespace Dual Chromium Residency
# ----------------------------------------------------------------------
if rep["configuredNetworkDevices"] != 0:
    errors.append(f"Expected 0 VZ network devices (Zero-NAT), got {rep['configuredNetworkDevices']}")

if int(rep["configuredMemoryMB"]) < 1536:
    errors.append(f"Expected >= 1536 MB GUI VM ceiling, got {rep['configuredMemoryMB']} MB")

boot_s = float(rep["coldBootReadySeconds"])
if boot_s >= 3.0:
    errors.append(f"Cold boot ready time {boot_s:.3f}s exceeded 3.0s threshold")

out1 = (rep["scale1xCheck"].get("outputs") or [{}])[0]
out2 = (rep["scale2xCheck"].get("outputs") or [{}])[0]
if out1.get("scale") != 1.0 or out1.get("logical_width") != out1.get("pixel_width"):
    errors.append(f"Scale 1.0x sync check failed: {out1}")
if out2.get("scale") != 2.0 or out2.get("logical_width") * 2 != out2.get("pixel_width"):
    errors.append(f"Retina Scale 2.0x sync check failed: {out2}")

gui_probe = rep["guiProbe"]
root_ns = gui_probe.get("root_namespaces") or {}
root_priv_wl = set(gui_probe.get("root_privileged_wayland_globals") or [])
if "wp_security_context_manager_v1" not in root_priv_wl:
    errors.append(f"Root Sway socket did not advertise wp_security_context_manager_v1: {sorted(root_priv_wl)}")

cages_by_id = {c["cage_id"]: c for c in (gui_probe.get("cages") or [])}
if set(cages_by_id.keys()) != {"cage-a", "cage-b"}:
    errors.append(f"Expected cage-a and cage-b in guiProbe, got {list(cages_by_id.keys())}")

cage_a = cages_by_id.get("cage-a", {})
cage_b = cages_by_id.get("cage-b", {})

# Verify all 5 Linux namespaces (net, mnt, uts, pid, ipc) have 3 distinct kernel inodes across Root / Cage A / Cage B
for ns_key in ("net", "mnt", "uts", "pid", "ipc"):
    inodes = {
        root_ns.get(ns_key, ""),
        (cage_a.get("namespaces") or {}).get(ns_key, ""),
        (cage_b.get("namespaces") or {}).get(ns_key, ""),
    }
    inodes.discard("")
    if len(inodes) != 3:
        errors.append(
            f"Namespace '{ns_key}' is NOT uniquely isolated across Root, Cage A, and Cage B: "
            f"root={root_ns.get(ns_key)}, A={(cage_a.get('namespaces') or {}).get(ns_key)}, B={(cage_b.get('namespaces') or {}).get(ns_key)}"
        )

# ----------------------------------------------------------------------
# 2. 20x Workspace Instant-Switch Latency (< 100ms P99, Persistent i3-ipc Socket)
# ----------------------------------------------------------------------
sw_samples = rep.get("switchSamples") or []
sw_stats = rep.get("switchStats") or {}
if len(sw_samples) < 20:
    errors.append(f"Expected >= 20 workspace switch samples, got {len(sw_samples)}")

p99_ms = float(sw_stats.get("p99RttMs", 9999.0))
median_ms = float(sw_stats.get("medianRttMs", 9999.0))
min_ms = float(sw_stats.get("minRttMs", 9999.0))
max_ms = float(sw_stats.get("maxRttMs", 9999.0))
guest_med_ms = float(sw_stats.get("medianGuestSwitchMs", 9999.0))

if p99_ms >= 100.0:
    errors.append(f"Workspace switch P99 RTT {p99_ms:.2f}ms exceeded 100.0ms Go/No-Go threshold")

ipc_connect_counts = {int(s.get("ipcConnectCount", 0)) for s in sw_samples}
if ipc_connect_counts != {1}:
    errors.append(
        f"Sway IPC persistent UNIX socket was NOT reused across switches (connect_counts={sorted(ipc_connect_counts)})"
    )

# ----------------------------------------------------------------------
# 3. Per-Cage Non-Root Sandbox, Regional Lock, Wayland Security Context & Chromium Policies
# ----------------------------------------------------------------------
expected_specs = {
    "cage-a": {
        "workspace": "cage-a",
        "app_id": "chromium-cage-a",
        "hostname": "cage-in",
        "timezone": "Asia/Kolkata",
        "accepted_js_timezones": {"Asia/Kolkata", "Asia/Calcutta"},
        "lang": "en-IN",
        "langs_prefix": ["en-IN", "en"],
        "mock_country": "IN",
        "mock_ip": "103.21.244.10",
        "mock_dns_pop": "BOM-India",
        "mock_route": "proxy-a",
    },
    "cage-b": {
        "workspace": "cage-b",
        "app_id": "chromium-cage-b",
        "hostname": "cage-us",
        "timezone": "America/Los_Angeles",
        "accepted_js_timezones": {"America/Los_Angeles"},
        "lang": "en-US",
        "langs_prefix": ["en-US", "en"],
        "mock_country": "US",
        "mock_ip": "104.28.14.20",
        "mock_dns_pop": "LAX-UnitedStates",
        "mock_route": "proxy-b",
    },
}

machine_ids: dict[str, str] = {}

for cid, exp in expected_specs.items():
    c = cages_by_id.get(cid)
    if not c:
        continue

    # Process security & native CONFIG_USER_NS=y Chromium sandbox (NO --no-sandbox!)
    psec = c["process_security"]
    if psec["uid"] != 1000 or psec["gid"] != 1000:
        errors.append(f"{cid} Chromium running as uid={psec['uid']}:gid={psec['gid']} (expected non-root 1000:1000)")
    if psec["no_sandbox_flag_present"]:
        errors.append(f"{cid} Chromium has forbidden --no-sandbox flag!")
    if not psec["wayland_flag_present"]:
        errors.append(f"{cid} Chromium missing --ozone-platform=wayland")
    if not psec["disable_quic_flag_present"]:
        errors.append(f"{cid} Chromium missing --disable-quic")
    if psec["seccomp_mode"] != 2:
        errors.append(f"{cid} Chromium main process seccomp_mode={psec['seccomp_mode']} (expected 2)")
    if int(psec["userns_isolated_child_count"]) < 1:
        errors.append(f"{cid} Chromium did not spawn USER_NS-sandboxed child renderers: {psec}")

    # Sway borderless full-viewport workspace binding
    win = c.get("sway_window") or {}
    if win.get("workspace") != exp["workspace"]:
        errors.append(f"{cid} Sway window landed on workspace={win.get('workspace')!r} (expected {exp['workspace']!r})")
    if win.get("app_id") != exp["app_id"]:
        errors.append(f"{cid} Sway window app_id={win.get('app_id')!r} (expected {exp['app_id']!r})")
    if win.get("border") != "none":
        errors.append(f"{cid} Sway window border={win.get('border')!r} (expected 'none')")
    if win.get("width") != out2.get("logical_width") or win.get("height") != out2.get("logical_height"):
        errors.append(
            f"{cid} Sway window rect {win.get('width')}x{win.get('height')} != full output {out2.get('logical_width')}x{out2.get('logical_height')}"
        )

    # Inside-namespace OS, filesystem, /dev/shm & Wayland wp-security-context-v1 verification
    ins = c["inside_namespace"]
    if ins["hostname"] != exp["hostname"]:
        errors.append(f"{cid} utsns hostname={ins['hostname']!r} (expected {exp['hostname']!r})")
    if ins["etc_timezone"] != exp["timezone"] or not ins["localtime_matches_zoneinfo"]:
        errors.append(f"{cid} mntns timezone/localtime mismatch: {ins}")

    mid = ins["machine_id"]
    machine_ids[cid] = mid
    if not re.fullmatch(r"[0-9a-f]{32}", mid) or mid == "0" * 32:
        errors.append(f"{cid} invalid /etc/machine-id: {mid!r}")

    if float(ins["dev_shm_size_mb"]) < 256.0:
        errors.append(f"{cid} /dev/shm size {ins['dev_shm_size_mb']} MB < 256 MB minimum")

    if ins["sibling_tmp_visible"] or ins["sibling_home_visible"]:
        errors.append(f"{cid} mntns leaked sibling /tmp or /home/cage files: {ins}")
    if ins["root_sway_sock_visible"]:
        errors.append(f"{cid} mntns exposed privileged /run/sway/sway-ipc.sock!")
    if ins["root_spike_agent_visible"] or ins["sibling_chromium_visible"]:
        errors.append(f"{cid} pidns leaked Root spike-agent or sibling Chromium process: {ins}")
    if ins["leaked_privileged_wayland_globals"]:
        errors.append(
            f"{cid} Wayland wp-security-context-v1 leaked privileged globals: {ins['leaked_privileged_wayland_globals']}"
        )

    pol_file = ins["managed_policy_file"]
    if (
        pol_file.get("DefaultGeolocationSetting") != 2
        or pol_file.get("WebRtcIPHandlingPolicy") != "disable_non_proxied_udp"
        or pol_file.get("DnsOverHttpsMode") != "off"
        or pol_file.get("QuicAllowed") is not False
    ):
        errors.append(f"{cid} spike_lock.json mismatch inside mntns: {pol_file}")

    # Live Chromium renderer JS + chrome://policy verification via isolated CDP
    cdp = c["cdp"]
    page = cdp["page_probe"]
    pol_loaded = cdp["chrome_policy_loaded"]

    if page["timezone"] not in exp["accepted_js_timezones"]:
        errors.append(
            f"{cid} Chromium JS Intl timeZone={page['timezone']!r} (expected one of {sorted(exp['accepted_js_timezones'])!r})"
        )
    if page["language"] != exp["lang"]:
        errors.append(f"{cid} Chromium JS navigator.language={page['language']!r} (expected {exp['lang']!r})")
    if page["languages"][:2] != exp["langs_prefix"]:
        errors.append(f"{cid} Chromium JS navigator.languages={page['languages']!r} (expected prefix {exp['langs_prefix']!r})")
    if page["geolocation_permission_state"] != "denied" or int(page["geolocation_error_code"]) != 1:
        errors.append(
            f"{cid} Chromium Geolocation was NOT denied by policy: state={page['geolocation_permission_state']!r}, code={page['geolocation_error_code']}"
        )
    if page["webrtc_candidates"]:
        errors.append(f"{cid} Chromium WebRTC leaked non-proxied ICE candidates: {page['webrtc_candidates']}")
    if page.get("next_hop_protocol") == "h3":
        errors.append(f"{cid} Chromium unexpectedly used QUIC/HTTP3!")

    for pol_name, is_ok in pol_loaded.items():
        if not is_ok:
            errors.append(f"{cid} chrome://policy did not show active {pol_name}: {pol_loaded}")

    if mode == "mock":
        exit_id = page.get("exit_identity") or {}
        if (
            exit_id.get("country") != exp["mock_country"]
            or exit_id.get("ip") != exp["mock_ip"]
            or exit_id.get("dns_pop") != exp["mock_dns_pop"]
            or exit_id.get("cage_route") != exp["mock_route"]
        ):
            errors.append(f"{cid} Chromium in-browser proxy exit identity mismatch: {exit_id}")
    else:
        open_urls = " ".join(p.get("url", "") for p in cdp.get("open_pages", []))
        if "browserleaks.com" not in open_urls and "gemini.google.com" not in open_urls:
            errors.append(f"{cid} live mode did not open browserleaks.com / gemini.google.com: {cdp.get('open_pages')}")

if machine_ids.get("cage-a") == machine_ids.get("cage-b"):
    errors.append(f"Cage A and Cage B share identical /etc/machine-id: {machine_ids}")

# Remote TCP-DNS attribution check
dns_a_txt = (rep["dnsProbeCageA"].get("stdout") or "").strip()
dns_b_txt = (rep["dnsProbeCageB"].get("stdout") or "").strip()
if rep["dnsProbeCageA"].get("exit_code") != 0 or not dns_a_txt:
    errors.append(f"Cage A remote TCP-DNS probe failed: {rep['dnsProbeCageA']}")
if rep["dnsProbeCageB"].get("exit_code") != 0 or not dns_b_txt:
    errors.append(f"Cage B remote TCP-DNS probe failed: {rep['dnsProbeCageB']}")

if mode == "mock":
    mock_a = rep.get("mockProxyAMetrics") or {}
    mock_b = rep.get("mockProxyBMetrics") or {}
    if int(mock_a.get("tcpDnsQueries", 0)) < 1 or int(mock_b.get("tcpDnsQueries", 0)) < 1:
        errors.append(f"Expected TCP-DNS queries through both MockProxies (DoH off): A={mock_a}, B={mock_b}")

# Zero-NAT Host / Hypervisor socket leak audit
if vz_socks:
    errors.append(f"Hypervisor com.apple.Virtualization.VirtualMachine opened unexpected IP sockets: {vz_socks}")
if mode == "mock":
    non_loopback = [ln for ln in host_socks if "127.0.0.1:" not in ln and "[::1]:" not in ln]
    if non_loopback:
        errors.append(f"Host GuluguluSpikeApp opened non-loopback sockets in offline mode: {non_loopback}")

guest_mem = rep["dualChromiumGuestMemInfoKB"]
post_balloon_mem = rep["postBalloonGuestMemInfoKB"]
pa = cage_a.get("cdp", {}).get("page_probe", {})
pb = cage_b.get("cdp", {}).get("page_probe", {})

print("----------------------------------------------------------------------")
print(f"  Verification Mode     : {mode.upper()} (Kernel {rep['guestKernel']}, RAM ceiling {rep['configuredMemoryMB']} MB, VZ NICs={rep['configuredNetworkDevices']})")
print(f"  Cold Boot -> vsock    : {boot_s:.3f}s (limit < 3.000s) | Dual Chromium Launch: {rep['launchGUI'].get('launch_elapsed_ms', 0):.0f}ms")
print(f"  Retina Scale Sync     : 1.0x={out1.get('logical_width')}x{out1.get('logical_height')} -> 2.0x={out2.get('logical_width')}x{out2.get('logical_height')} ({out2.get('pixel_width')}x{out2.get('pixel_height')} px)")
print(f"  20x Workspace Switch  : min={min_ms:.2f}ms | median={median_ms:.2f}ms | P99={p99_ms:.2f}ms (< 100.0ms) | max={max_ms:.2f}ms")
print(f"                          Guest Sway persistent i3-ipc median={guest_med_ms:.2f}ms (UNIX socket connects={sorted(ipc_connect_counts)})")
print(f"  5-Namespace Isolation : net / mnt / uts / pid / ipc = 3/3 distinct inodes (Root != Cage A != Cage B)")
print(f"  Wayland Security Ctx  : wp-security-context-v1 active; leaked privileged globals: A=0, B=0")
print(f"  Cage A (🇮🇳 IN)        : ws={cage_a['sway_window']['workspace']} | uid={cage_a['process_security']['uid']} (USER_NS children={cage_a['process_security']['userns_isolated_child_count']}, --no-sandbox=False)")
print(f"                          host={cage_a['inside_namespace']['hostname']} | tz={pa.get('timezone')} | lang={pa.get('language')} {pa.get('languages')}")
print(f"                          machine-id={machine_ids.get('cage-a')} | /dev/shm={cage_a['inside_namespace']['dev_shm_size_mb']}MB")
print(f"                          geo={pa.get('geolocation_permission_state')}(code={pa.get('geolocation_error_code')}) | webrtc_leaks={len(pa.get('webrtc_candidates', []))} | chrome://policy=4/4 OK")
print(f"  Cage B (🇺🇸 US)        : ws={cage_b['sway_window']['workspace']} | uid={cage_b['process_security']['uid']} (USER_NS children={cage_b['process_security']['userns_isolated_child_count']}, --no-sandbox=False)")
print(f"                          host={cage_b['inside_namespace']['hostname']} | tz={pb.get('timezone')} | lang={pb.get('language')} {pb.get('languages')}")
print(f"                          machine-id={machine_ids.get('cage-b')} | /dev/shm={cage_b['inside_namespace']['dev_shm_size_mb']}MB")
print(f"                          geo={pb.get('geolocation_permission_state')}(code={pb.get('geolocation_error_code')}) | webrtc_leaks={len(pb.get('webrtc_candidates', []))} | chrome://policy=4/4 OK")
print(f"  Dual-Chromium Memory  : Host /usr/bin/footprint = {fp_info['total_mb']:.2f} MB {fp_info['processes_mb']}")
print(f"                          Guest /proc/meminfo Used = {guest_mem['MemUsed']/1024.0:.1f} MB / {guest_mem['MemTotal']/1024.0:.0f} MB (Balloon target -> {rep['balloonTargetAfterShrinkMB']} MB)")
print("----------------------------------------------------------------------")

if errors:
    for err in errors:
        print(f"FAIL: {err}", file=sys.stderr)
    sys.exit(1)

print("PASS: Step 0.3 Go/No-Go criteria ALL PASSED.")
PY
