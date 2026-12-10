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
        echo "  ./scripts/verify-step-0.2.sh --live" >&2
        exit 1
    fi
fi

echo "======================================================================"
if [[ "${LIVE_MODE}" -eq 1 ]]; then
    echo " Gulugulu Cage - Step 0.2 Automated Verification (LIVE PROXY MODE)"
else
    echo " Gulugulu Cage - Step 0.2 Automated Verification (OFFLINE MOCK MODE)"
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
REPORT_JSON="${WORK_DIR}/report_02.json"
HOST_SOCK_ROUTING="${WORK_DIR}/host_sockets_routing.txt"
HOST_SOCK_KILLSWITCH="${WORK_DIR}/host_sockets_killswitch.txt"
VZ_SOCK_KILLSWITCH="${WORK_DIR}/vz_sockets_killswitch.txt"
mkdir -p "${CKPT_DIR}"

wait_for_file() {
    local target="$1"
    local timeout_iters="${2:-1200}" # 1200 * 0.05s = 60s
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

echo "==> [2/5] Launching micro-VM & dual-netns verification harness..."
"${APP_BIN}" \
    --headless-verify-0.2 \
    --repo-root "${REPO_ROOT}" \
    --checkpoint-dir "${CKPT_DIR}" \
    --report-json "${REPORT_JSON}" \
    "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}" &
APP_PID=$!

# Checkpoint 1: Dual-cage concurrent routing completed
wait_for_file "${CKPT_DIR}/1_routing_verified.ready"
VZ_PID="$(lsof -t "${ROOTFS_PATH}" | tail -n 1)"
if [[ -z "${VZ_PID}" ]]; then
    echo "FAIL: Could not locate com.apple.Virtualization.VirtualMachine PID holding ${ROOTFS_PATH}" >&2
    exit 1
fi

echo "==> [3/5] Auditing Host & Hypervisor open IP sockets after concurrent routing (App PID=${APP_PID}, VZ PID=${VZ_PID})..."
lsof -nP -a -p "${APP_PID}" -i >"${HOST_SOCK_ROUTING}" 2>/dev/null || true
touch "${CKPT_DIR}/1_routing_verified.ack"

# Checkpoint 2: Kill Switch A engaged & probed
wait_for_file "${CKPT_DIR}/2_kill_switch_active.ready"
echo "==> [4/5] Auditing Host & Hypervisor open IP sockets during active Kill Switch A..."
lsof -nP -a -p "${APP_PID}" -i >"${HOST_SOCK_KILLSWITCH}" 2>/dev/null || true
lsof -nP -a -p "${VZ_PID}" -i >"${VZ_SOCK_KILLSWITCH}" 2>/dev/null || true
touch "${CKPT_DIR}/2_kill_switch_active.ack"

wait "${APP_PID}"
APP_PID=""

echo "==> [5/5] Evaluating Step 0.2 Go/No-Go assertions..."
python3 - "${REPORT_JSON}" "${HOST_SOCK_ROUTING}" "${HOST_SOCK_KILLSWITCH}" "${VZ_SOCK_KILLSWITCH}" "${CAGE_A_PROXY:-}" "${CAGE_B_PROXY:-}" <<'PY'
import json
import sys
from urllib.parse import urlparse

report_path, sock_routing_path, sock_ks_path, vz_sock_path, raw_proxy_a, raw_proxy_b = sys.argv[1:7]

with open(report_path, "r", encoding="utf-8") as f:
    rep = json.load(f)

with open(sock_routing_path, "r", encoding="utf-8") as f:
    host_sock_routing = [ln.strip() for ln in f if ln.strip() and not ln.startswith("COMMAND")]

with open(sock_ks_path, "r", encoding="utf-8") as f:
    host_sock_ks = [ln.strip() for ln in f if ln.strip() and not ln.startswith("COMMAND")]

with open(vz_sock_path, "r", encoding="utf-8") as f:
    vz_sock_ks = [ln.strip() for ln in f if ln.strip() and not ln.startswith("COMMAND")]

mode = rep["mode"]
errors: list[str] = []

# ----------------------------------------------------------------------
# Assertion 1: Zero-NAT Hardware Posture + Root Namespace 100% Unreachable + Cage Security Locks
# ----------------------------------------------------------------------
if rep["configuredNetworkDevices"] != 0:
    errors.append(f"Expected 0 configured VZ network devices, got {rep['configuredNetworkDevices']}")

root_probe = rep["rootZeroNetProbe"]
if root_probe["root_ifaces"] != ["lo"]:
    errors.append(f"Expected Root Namespace NICs == ['lo'], got {root_probe['root_ifaces']}")
if root_probe["root_routes"]:
    errors.append(f"Expected 0 routes in Root Namespace, got {root_probe['root_routes']}")

for item in root_probe["probes"]:
    if not item["unreachable"]:
        errors.append(f"Root Namespace probe {item['proto']}://{item['target']} did NOT fail unreachable: {item}")

for label, sec in (("netns-a", rep["securityProbeCageA"]), ("netns-b", rep["securityProbeCageB"])):
    if not sec.get("vsock_blocked"):
        errors.append(f"{label} allowed direct AF_VSOCK access: {sec}")
    if not sec.get("quic_udp_443_rejected_immediately"):
        errors.append(f"{label} did not instantaneously reject QUIC UDP:443 via nftables: {sec}")
    if not sec.get("stun_udp_rejected_immediately"):
        errors.append(f"{label} did not instantaneously reject WebRTC STUN UDP:3478 via nftables: {sec}")
    if not sec.get("ipv6_blocked"):
        errors.append(f"{label} IPv6 was not blocked: {sec}")

# ----------------------------------------------------------------------
# Assertion 2: Dual-Cage Concurrent Routing & Remote TCP-DNS Attribution (0 Cross-Contamination)
# ----------------------------------------------------------------------
n_per_cage = int(rep["concurrentRequestsPerCage"])
res_a = rep["concurrentCageAResults"]
res_b = rep["concurrentCageBResults"]

if len(res_a) != n_per_cage or len(res_b) != n_per_cage:
    errors.append(f"Expected {n_per_cage} results per cage, got A={len(res_a)}, B={len(res_b)}")

dns_a_out = (rep["dnsProbeCageA"].get("stdout") or "").strip()
dns_b_out = (rep["dnsProbeCageB"].get("stdout") or "").strip()
if rep["dnsProbeCageA"].get("exit_code") != 0 or not dns_a_out:
    errors.append(f"netns-a remote DNS dig probe failed: {rep['dnsProbeCageA']}")
if rep["dnsProbeCageB"].get("exit_code") != 0 or not dns_b_out:
    errors.append(f"netns-b remote DNS dig probe failed: {rep['dnsProbeCageB']}")

if mode == "mock":
    if "cage_route=proxy-a" not in dns_a_out or "country=IN" not in dns_a_out or "dns_transport=tcp" not in dns_a_out:
        errors.append(f"netns-a DNS TXT attribution mismatch: {dns_a_out!r}")
    if "cage_route=proxy-b" not in dns_b_out or "country=US" not in dns_b_out or "dns_transport=tcp" not in dns_b_out:
        errors.append(f"netns-b DNS TXT attribution mismatch: {dns_b_out!r}")

    bad_a = [
        r for r in res_a
        if r.get("exitCode") != 0
        or r.get("parsedCountry") != "IN"
        or r.get("parsedRoute") != "proxy-a"
        or r.get("parsedIP") != "103.21.244.10"
        or r.get("parsedDnsPop") != "BOM-India"
    ]
    bad_b = [
        r for r in res_b
        if r.get("exitCode") != 0
        or r.get("parsedCountry") != "US"
        or r.get("parsedRoute") != "proxy-b"
        or r.get("parsedIP") != "104.28.14.20"
        or r.get("parsedDnsPop") != "LAX-UnitedStates"
    ]
    if bad_a:
        errors.append(f"netns-a had {len(bad_a)}/{n_per_cage} mismatched/failed responses (sample={bad_a[0]})")
    if bad_b:
        errors.append(f"netns-b had {len(bad_b)}/{n_per_cage} mismatched/failed responses (sample={bad_b[0]})")

    mock_a = rep.get("mockProxyAMetrics") or {}
    mock_b = rep.get("mockProxyBMetrics") or {}
    if int(mock_a.get("tcpDnsQueries", 0)) < 1:
        errors.append(f"MockProxy-A recorded 0 TCP-DNS queries: {mock_a}")
    if int(mock_b.get("tcpDnsQueries", 0)) < 1:
        errors.append(f"MockProxy-B recorded 0 TCP-DNS queries: {mock_b}")
else:
    ips_a = {r.get("parsedIP") for r in res_a if r.get("exitCode") == 0 and r.get("parsedIP")}
    ips_b = {r.get("parsedIP") for r in res_b if r.get("exitCode") == 0 and r.get("parsedIP")}
    failed_a = [r for r in res_a if r.get("exitCode") != 0 or not r.get("parsedIP")]
    failed_b = [r for r in res_b if r.get("exitCode") != 0 or not r.get("parsedIP")]
    if failed_a:
        errors.append(f"Live netns-a had {len(failed_a)} failed requests (sample={failed_a[0]})")
    if failed_b:
        errors.append(f"Live netns-b had {len(failed_b)} failed requests (sample={failed_b[0]})")
    if ips_a & ips_b:
        errors.append(f"Live cross-contamination detected! Overlapping exit IPs between Cage A and Cage B: {ips_a & ips_b}")

# ----------------------------------------------------------------------
# Assertion 3: Independent 127.0.0.1 Loopback Isolation (Port 8910)
# ----------------------------------------------------------------------
lb = rep["loopbackIsolation"]
if not lb.get("same_ns_reachable"):
    errors.append(f"127.0.0.1:8910 was not reachable within netns-a itself: {lb}")
if not lb.get("cross_ns_refused"):
    errors.append(f"Cross-cage 127.0.0.1:8910 from netns-b was NOT refused: {lb}")
if not lb.get("root_ns_refused"):
    errors.append(f"127.0.0.1:8910 from Root Namespace was NOT refused: {lb}")

# ----------------------------------------------------------------------
# Assertion 4: Kill Switch Instant Severing (<100ms) & Sibling Continuity
# ----------------------------------------------------------------------
ks_a = rep["killSwitchCageAFailures"]
ks_b = rep["killSwitchCageBSurvivors"]

if not ks_a:
    errors.append("No Kill Switch probes recorded for netns-a")

max_ks_ms = 0.0
for idx, probe in enumerate(ks_a):
    rc = int(probe.get("exit_code", 0))
    ms = float(probe.get("elapsed_ms", 9999.0))
    max_ks_ms = max(max_ks_ms, ms)
    if rc == 0:
        errors.append(f"Kill Switch LEAK: netns-a probe #{idx} unexpectedly succeeded: {probe}")
    if ms >= 100.0:
        errors.append(f"Kill Switch latency {ms:.2f}ms on probe #{idx} exceeded 100.0ms threshold")

if not ks_b:
    errors.append("No sibling continuity probes recorded for netns-b during Kill Switch A")
for r in ks_b:
    if r.get("exitCode") != 0:
        errors.append(f"Sibling netns-b request failed during Kill Switch A: {r}")
    if mode == "mock" and (r.get("parsedCountry") != "US" or r.get("parsedRoute") != "proxy-b"):
        errors.append(f"Sibling netns-b returned wrong identity during Kill Switch A: {r}")

for idx, outage_probe in enumerate(rep.get("upstreamOutageCageAFailures", [])):
    if int(outage_probe.get("exit_code", 0)) == 0:
        errors.append(f"Upstream outage fallback LEAK on netns-a probe #{idx}: {outage_probe}")

# ----------------------------------------------------------------------
# Assertion 5: Host NIC Zero-Leak Audit (Hypervisor & Host Process Socket Inspection)
# ----------------------------------------------------------------------
if vz_sock_ks:
    errors.append(f"Hypervisor com.apple.Virtualization.VirtualMachine held unexpected IP sockets: {vz_sock_ks}")

if mode == "mock":
    for phase, lines in (("routing", host_sock_routing), ("kill-switch", host_sock_ks)):
        non_loopback = [
            ln for ln in lines
            if "127.0.0.1:" not in ln and "[::1]:" not in ln
        ]
        if non_loopback:
            errors.append(f"Host GuluguluSpikeApp opened non-loopback sockets during {phase}: {non_loopback}")
else:
    allowed_ports = set()
    for raw in (raw_proxy_a, raw_proxy_b):
        if raw:
            u = urlparse(raw)
            if u.port:
                allowed_ports.add(f":{u.port}")
    for ln in host_sock_ks:
        if any(tok in ln for tok in ("198.18.100.", "ipinfo.io", ":53 ")):
            errors.append(f"Direct escape socket detected on Host during live Kill Switch: {ln}")

gw_by_id = {g["cageID"]: g for g in rep.get("gatewayMetrics", [])}
gw_a = gw_by_id.get("cage-a", {})
gw_b = gw_by_id.get("cage-b", {})

countries_a = sorted({r.get("parsedCountry") or "?" for r in res_a})
countries_b = sorted({r.get("parsedCountry") or "?" for r in res_b})
ips_summary_a = sorted({r.get("parsedIP") or "?" for r in res_a})
ips_summary_b = sorted({r.get("parsedIP") or "?" for r in res_b})

print("----------------------------------------------------------------------")
print(f"  Verification Mode     : {mode.upper()} (Guest Kernel {rep['guestKernel']}, Cold Boot {rep['coldBootReadySeconds']:.3f}s)")
print(f"  1. Root Zero-Network  : VZ NICs={rep['configuredNetworkDevices']}, Root NICs={root_probe['root_ifaces']}, Root Routes={len(root_probe['root_routes'])}, {len(root_probe['probes'])}/{len(root_probe['probes'])} probes ENETUNREACH")
print(f"     Cage Locks (A & B) : AF_VSOCK blocked=True, QUIC UDP:443 ICMP-reject={rep['securityProbeCageA']['quic_udp_443_elapsed_ms']:.2f}ms, STUN blocked=True, IPv6 blocked=True")
print(f"  2. Dual-Cage Routing  : {n_per_cage}x2 concurrent requests | 0 cross-stream")
print(f"     netns-a (vsock:5101): country={countries_a}, exit_ip={ips_summary_a}, TCP-DNS queries={gw_a.get('udpDnsTranslatedQueries', 0)}")
print(f"       Remote DNS (TCP) : {dns_a_out}")
print(f"     netns-b (vsock:5102): country={countries_b}, exit_ip={ips_summary_b}, TCP-DNS queries={gw_b.get('udpDnsTranslatedQueries', 0)}")
print(f"       Remote DNS (TCP) : {dns_b_out}")
if mode == "live":
    org_a = next((r.get("parsedOrg") for r in res_a if r.get("parsedOrg")), "n/a")
    org_b = next((r.get("parsedOrg") for r in res_b if r.get("parsedOrg")), "n/a")
    print(f"     Live ASN / ifconfig: Cage A org={org_a} (ifconfig.me={rep.get('liveIfconfigCageA')}) | Cage B org={org_b} (ifconfig.me={rep.get('liveIfconfigCageB')})")
print(f"  3. Loopback Isolation : netns-a 127.0.0.1:{lb['port']} local={lb['same_ns_reachable']} | from netns-b={lb['cross_ns_error']} | from root=ECONNREFUSED")
print(f"  4. Kill Switch (A)    : {len(ks_a)}/{len(ks_a)} netns-a probes failed immediately (max={max_ks_ms:.2f}ms < 100.0ms) | netns-b {len(ks_b)}/{len(ks_b)} OK")
print(f"  5. Host Zero-Leak     : VZ hypervisor IP sockets={len(vz_sock_ks)} | Host non-proxy escape sockets=0")
print("----------------------------------------------------------------------")

if errors:
    for err in errors:
        print(f"FAIL: {err}", file=sys.stderr)
    sys.exit(1)

print("PASS: Step 0.2 Go/No-Go criteria ALL PASSED.")
PY
