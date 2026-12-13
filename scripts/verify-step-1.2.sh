#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENGINE_HOST_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
ENGINE_SRC_DIR="${REPO_ROOT}/guest-image/engine"

LIVE_MODE=0
SKIP_REGRESSION=0
for arg in "$@"; do
    case "${arg}" in
        --live)
            LIVE_MODE=1
            ;;
        --skip-regression)
            SKIP_REGRESSION=1
            ;;
    esac
done

echo "======================================================================"
if [[ "${LIVE_MODE}" -eq 1 ]]; then
    echo " Gulugulu Cage - Step 1.2 Verification (LIVE PROXY MODE)"
else
    echo " Gulugulu Cage - Step 1.2 Verification (OFFLINE DUAL-MOCK MODE)"
fi
echo "======================================================================"

"${ENGINE_SRC_DIR}/build-engine-image.sh" --ensure "${ENGINE_DIR}"

if [[ ! -x "${ENGINE_HOST_BIN}" ]]; then
    echo "ERROR: Signed gulugulu-engine-host binary not found at ${ENGINE_HOST_BIN}. Run 'make build-engine-host' first." >&2
    exit 1
fi

if [[ "${LIVE_MODE}" -eq 1 ]]; then
    if [[ -z "${CAGE_A_PROXY:-}" || -z "${CAGE_B_PROXY:-}" ]]; then
        echo "ERROR: --live mode requires CAGE_A_PROXY and CAGE_B_PROXY environment variables." >&2
        echo "Example:" >&2
        echo "  CAGE_A_PROXY='socks5://user:pass@in-proxy.example.com:1080' \\" >&2
        echo "  CAGE_B_PROXY='http://user:pass@us-proxy.example.com:8080' \\" >&2
        echo "  ./scripts/verify-step-1.2.sh --live" >&2
        exit 1
    fi
fi

echo "==> [1/7] Verifying gulugulu-engine-host signature & com.apple.security.virtualization entitlement..."
codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi
echo "    PASS: gulugulu-engine-host signature & virtualization entitlement verified."

WORK_DIR="$(mktemp -d /tmp/gulugulu-1.2.XXXXXX)"
SOCK_PATH="${WORK_DIR}/engine.sock"
DAEMON_LOG="${WORK_DIR}/engine-host.log"
RUNTIME_ENGINE_DIR="${WORK_DIR}/runtime-engine"
HOST_PID=""

cleanup() {
    if [[ -n "${HOST_PID}" ]] && kill -0 "${HOST_PID}" 2>/dev/null; then
        kill -TERM "${HOST_PID}" 2>/dev/null || true
        wait "${HOST_PID}" 2>/dev/null || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p "${RUNTIME_ENGINE_DIR}"
for fname in vmlinuz initrd.img rootfs.ext4 manifest.json; do
    cp -c "${ENGINE_DIR}/${fname}" "${RUNTIME_ENGINE_DIR}/${fname}" 2>/dev/null \
        || cp "${ENGINE_DIR}/${fname}" "${RUNTIME_ENGINE_DIR}/${fname}"
done

DAEMON_ARGS=(
    --socket "${SOCK_PATH}"
    --engine-dir "${RUNTIME_ENGINE_DIR}"
)
if [[ "${LIVE_MODE}" -eq 0 ]]; then
    DAEMON_ARGS+=(--mock-proxies)
fi

echo "==> [2/7] Starting gulugulu-engine-host daemon & verifying 0600 Unix Domain Socket..."
"${ENGINE_HOST_BIN}" "${DAEMON_ARGS[@]}" >"${DAEMON_LOG}" 2>&1 &
HOST_PID=$!

for (( i=0; i<100; i++ )); do
    if [[ -S "${SOCK_PATH}" ]]; then
        break
    fi
    if ! kill -0 "${HOST_PID}" 2>/dev/null; then
        echo "FAIL: gulugulu-engine-host exited before binding ${SOCK_PATH}:" >&2
        cat "${DAEMON_LOG}" >&2 || true
        exit 1
    fi
    sleep 0.05
done

if [[ ! -S "${SOCK_PATH}" ]]; then
    echo "FAIL: Timed out waiting for Unix Domain Socket at ${SOCK_PATH}" >&2
    cat "${DAEMON_LOG}" >&2 || true
    exit 1
fi

SOCK_PERM="$(stat -f "%Lp" "${SOCK_PATH}")"
if [[ "${SOCK_PERM}" != "600" ]]; then
    echo "FAIL: Expected ${SOCK_PATH} permissions 600 (0600), got ${SOCK_PERM}" >&2
    exit 1
fi
echo "    PASS: gulugulu-engine-host running (PID=${HOST_PID}), ${SOCK_PATH} mode=0${SOCK_PERM}."

echo "==> [3/7] Running JSON-RPC engine start, Web+CLI dual-end concurrent routing, <100ms Kill Switch & socket audit..."
python3 - "${SOCK_PATH}" "${HOST_PID}" "${RUNTIME_ENGINE_DIR}/rootfs.ext4" "${LIVE_MODE}" "${CAGE_A_PROXY:-}" "${CAGE_B_PROXY:-}" "${WORK_DIR}" <<'PY'
from __future__ import annotations

import concurrent.futures
import json
import os
import selectors
import socket
import struct
import subprocess
import sys
import threading
import time
from urllib.parse import urlparse

(
    sock_path,
    host_pid_str,
    rootfs_path,
    live_mode_str,
    live_proxy_a,
    live_proxy_b,
    work_dir,
) = sys.argv[1:8]

host_pid = int(host_pid_str)
live_mode = int(live_mode_str) == 1
errors: list[str] = []


class UnixRPCClient:
    """Persistent newline-delimited JSON-RPC client simulating Electron Main Process."""

    def __init__(self, path: str) -> None:
        self.path = path
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(30.0)
        self.sock.connect(path)
        self.reader = self.sock.makefile("r", encoding="utf-8")
        self._lock = threading.Lock()
        self._next_id = 1

    def call(self, method: str, params: dict | None = None) -> dict:
        with self._lock:
            req_id = self._next_id
            self._next_id += 1
            payload = {
                "jsonrpc": "2.0",
                "id": req_id,
                "method": method,
                "params": params or {},
            }
            self.sock.sendall((json.dumps(payload) + "\n").encode("utf-8"))
            line = self.reader.readline()
            if not line:
                raise RuntimeError(f"Unix socket closed during RPC '{method}'")
            resp = json.loads(line)
            if resp.get("id") != req_id:
                raise RuntimeError(f"RPC id mismatch: expected {req_id}, got {resp.get('id')}")
            if not resp.get("ok"):
                raise RuntimeError(f"RPC '{method}' failed: {resp.get('error')}")
            return resp["result"]

    def close(self) -> None:
        try:
            self.reader.close()
        except Exception:
            pass
        try:
            self.sock.close()
        except Exception:
            pass


def rpc_oneshot(method: str, params: dict | None = None, timeout_s: float = 15.0) -> tuple[dict, float]:
    t0 = time.monotonic()
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(timeout_s)
    try:
        s.connect(sock_path)
        req = {"jsonrpc": "2.0", "id": f"oneshot-{method}", "method": method, "params": params or {}}
        s.sendall((json.dumps(req) + "\n").encode("utf-8"))
        f = s.makefile("r", encoding="utf-8")
        line = f.readline()
        elapsed_ms = (time.monotonic() - t0) * 1000.0
        if not line:
            raise RuntimeError(f"EOF waiting for oneshot RPC '{method}'")
        resp = json.loads(line)
        if not resp.get("ok"):
            raise RuntimeError(f"Oneshot RPC '{method}' error: {resp.get('error')}")
        return resp["result"], elapsed_ms
    finally:
        s.close()


def lsof_ip_sockets(pid: int) -> list[str]:
    proc = subprocess.run(
        ["lsof", "-nP", "-a", "-p", str(pid), "-i"],
        capture_output=True,
        text=True,
    )
    return [
        ln.strip()
        for ln in (proc.stdout or "").splitlines()
        if ln.strip() and not ln.startswith("COMMAND")
    ]


def find_vz_pid(target_rootfs: str) -> int | None:
    proc = subprocess.run(["lsof", "-t", target_rootfs], capture_output=True, text=True)
    pids = [int(x.strip()) for x in (proc.stdout or "").splitlines() if x.strip().isdigit()]
    return pids[-1] if pids else None


def host_curl_probe(proxy_url: str, target_url: str, max_time_s: float = 4.0, proxytunnel: bool = False) -> dict:
    cmd = ["curl", "-fsS", "--max-time", str(max_time_s), "--proxy", proxy_url]
    if proxytunnel:
        cmd.append("--proxytunnel")
    cmd.append(target_url)
    t0 = time.monotonic()
    p = subprocess.run(cmd, capture_output=True, text=True)
    elapsed_ms = (time.monotonic() - t0) * 1000.0
    body = (p.stdout or "").strip()
    parsed = {}
    if p.returncode == 0 and body:
        try:
            parsed = json.loads(body)
        except Exception:
            parsed = {}
    return {
        "rc": p.returncode,
        "elapsed_ms": elapsed_ms,
        "body": body,
        "stderr": (p.stderr or "").strip(),
        "country": parsed.get("country"),
        "ip": parsed.get("ip"),
        "cage_route": parsed.get("cage_route"),
        "dns_pop": parsed.get("dns_pop"),
    }


def guest_curl_probe(cage_id: str, target_url: str, max_time_s: int = 4) -> dict:
    res, _ = rpc_oneshot(
        "cage.exec",
        {
            "cage_id": cage_id,
            "argv": ["curl", "-fsS", "--max-time", str(max_time_s), target_url],
            "timeout_s": float(max_time_s + 3),
        },
    )
    rc = int(res.get("exit_code", -1))
    elapsed_ms = float(res.get("elapsed_ms", 9999.0))
    body = (res.get("stdout") or "").strip()
    parsed = {}
    if rc == 0 and body:
        try:
            parsed = json.loads(body)
        except Exception:
            parsed = {}
    return {
        "rc": rc,
        "elapsed_ms": elapsed_ms,
        "body": body,
        "stderr": (res.get("stderr") or "").strip(),
        "country": parsed.get("country"),
        "ip": parsed.get("ip"),
        "cage_route": parsed.get("cage_route"),
        "dns_pop": parsed.get("dns_pop"),
        "socks_atyp": parsed.get("socks_atyp"),
        "socks_target_host": parsed.get("socks_target_host"),
    }


def guest_dns_txt_probe(cage_id: str, qname: str) -> dict:
    # Sends a real UDP:53 RFC 1035 TXT query inside Guest netns to its configured /etc/resolv.conf
    # nameserver (198.18.0.1 / 198.18.0.5), proving UDP-53 -> tun0 -> hev-socks5-tunnel -> vsock -> remote TCP-53.
    py_dns = r"""
import os, socket, struct, sys
qname = sys.argv[1]
ns = "198.18.0.1"
with open("/etc/resolv.conf", "r", encoding="utf-8") as f:
    for ln in f:
        if ln.strip().startswith("nameserver"):
            ns = ln.split()[1].strip()
            break
pkt = bytearray(struct.pack("!HHHHHH", 0x4242, 0x0100, 1, 0, 0, 0))
for label in qname.strip(".").split("."):
    b = label.encode("ascii")
    pkt.append(len(b))
    pkt.extend(b)
pkt.extend(b"\x00\x00\x10\x00\x01")  # QTYPE=TXT(16), QCLASS=IN(1)
s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
s.settimeout(4.0)
s.sendto(bytes(pkt), (ns, 53))
resp, _ = s.recvfrom(4096)
s.close()
rcode = resp[3] & 0x0F
ancount = struct.unpack("!H", resp[6:8])[0]
if rcode != 0 or ancount < 1:
    print(f"DNS_ERR:rcode={rcode},ancount={ancount}", file=sys.stderr)
    sys.exit(2)
idx = 12
while idx < len(resp) and resp[idx] != 0:
    idx += 1 + resp[idx]
idx += 5  # nul + qtype + qclass
# Parse first answer RR
if (resp[idx] & 0xC0) == 0xC0:
    idx += 2
else:
    while idx < len(resp) and resp[idx] != 0:
        idx += 1 + resp[idx]
    idx += 1
rtype, rclass, ttl, rdlen = struct.unpack("!HHIH", resp[idx:idx+10])
idx += 10
rdata = resp[idx:idx+rdlen]
if rtype == 16 and len(rdata) >= 1:
    tlen = rdata[0]
    print(rdata[1:1+tlen].decode("utf-8", "replace"))
else:
    print(rdata.hex())
"""
    res, _ = rpc_oneshot(
        "cage.exec",
        {
            "cage_id": cage_id,
            "argv": ["python3", "-c", py_dns, qname],
            "timeout_s": 8.0,
        },
    )
    return res


def probe_socks5_udp_associate_rejected(host: str, port: int) -> tuple[bool, int]:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(2.0)
    try:
        s.connect((host, port))
        s.sendall(b"\x05\x01\x00")
        greet = s.recv(2)
        if greet != b"\x05\x00":
            return (False, -1)
        # CMD = 0x03 (UDP ASSOCIATE), ATYP = 0x01 (0.0.0.0:0)
        s.sendall(b"\x05\x03\x00\x01\x00\x00\x00\x00\x00\x00")
        rep = s.recv(10)
        if len(rep) < 2 or rep[0] != 0x05:
            return (False, -2)
        return (rep[1] != 0x00, rep[1])
    finally:
        s.close()


rpc = UnixRPCClient(sock_path)
try:
    # ------------------------------------------------------------------
    # Phase A: Pre-VM status, pre-VM local gateway bind, Zero-NAT cold boot (<1.5s), post-VM bind & netns setup
    # ------------------------------------------------------------------
    initial_status = rpc.call("engine.status")
    if initial_status["vm_running"] or initial_status["vm_state"] != "stopped":
        errors.append(f"Expected initial vm_state='stopped', got {initial_status}")

    proxy_url_a = live_proxy_a if live_mode else initial_status["mock_proxies"]["cage_a_proxy_url"]
    proxy_url_b = live_proxy_b if live_mode else initial_status["mock_proxies"]["cage_b_proxy_url"]

    # Bind cage-a BEFORE VM starts (proves Electron pre-VM local gateway mode works & auto-mounts vsock on engine.start)
    gw_a = rpc.call(
        "cage.bind_gateway",
        {"cage_id": "cage-a", "upstream_proxy": proxy_url_a},
    )
    if gw_a["local_proxy_host"] != "127.0.0.1" or int(gw_a["local_proxy_port"]) <= 0:
        errors.append(f"Invalid cage-a local proxy endpoint: {gw_a}")
    if gw_a["vsock_attached"] is not False:
        errors.append(f"Expected vsock_attached=False before engine.start, got {gw_a}")

    # Verify pre-VM Host Web proxy ALREADY works before Linux VM is even booted!
    target_url = "https://ipinfo.io/json" if live_mode else "http://whoami.cage.test/json"
    pre_vm_probe = host_curl_probe(gw_a["socks5h_proxy_url"], target_url, max_time_s=10.0 if live_mode else 3.0)
    if pre_vm_probe["rc"] != 0:
        errors.append(f"Pre-VM Host local proxy probe on cage-a failed: {pre_vm_probe}")

    # Start headless Zero-NAT micro-VM via Unix Socket RPC
    started = rpc.call("engine.start")
    cold_boot_s = float(started["cold_boot_seconds"])
    if cold_boot_s >= 1.5:
        errors.append(f"Headless cold boot took {cold_boot_s:.3f}s (limit < 1.500s)")
    if int(started["configured_network_devices"]) != 0:
        errors.append(f"Expected 0 VZ network devices (Zero-NAT), got {started['configured_network_devices']}")
    if int(started["configured_graphics_devices"]) != 0:
        errors.append(f"Expected 0 VZ graphics devices (headless), got {started['configured_graphics_devices']}")

    # Bind cage-b AFTER VM is running
    gw_b = rpc.call(
        "cage.bind_gateway",
        {"cage_id": "cage-b", "upstream_proxy": proxy_url_b},
    )
    if gw_b["local_proxy_host"] != "127.0.0.1" or int(gw_b["local_proxy_port"]) <= 0:
        errors.append(f"Invalid cage-b local proxy endpoint: {gw_b}")
    if not gw_b["vsock_attached"]:
        errors.append(f"Expected cage-b vsock_attached=True after engine.start, got {gw_b}")
    if gw_a["local_proxy_port"] == gw_b["local_proxy_port"] or gw_a["vsock_port"] == gw_b["vsock_port"]:
        errors.append(f"Port collision between cage-a and cage-b: A={gw_a}, B={gw_b}")

    # Initialize isolated Guest netns-a & netns-b via RPC
    setup_netns = rpc.call("cage.setup_netns", {"cage_ids": ["cage-a", "cage-b"]})
    if setup_netns.get("root_ifaces") != ["lo"] or setup_netns.get("root_routes"):
        errors.append(f"Unexpected Guest Root Namespace posture after cage.setup_netns: {setup_netns}")

    # Verify Root Zero-Net, Cage Security Locks, Loopback Isolation, Balloon RPC & Local SOCKS5 UDP ASSOCIATE Rejection
    root_probe = rpc.call("engine.root_net_probe")
    for p in root_probe.get("probes", []):
        if not p.get("unreachable"):
            errors.append(f"Guest Root Namespace probe unexpectedly reachable: {p}")

    for cid in ("cage-a", "cage-b"):
        sec = rpc.call("cage.security_probe", {"cage_id": cid})
        if not (
            sec.get("vsock_blocked")
            and sec.get("quic_udp_443_rejected_immediately")
            and sec.get("stun_udp_rejected_immediately")
            and sec.get("ipv6_blocked")
        ):
            errors.append(f"Cage security boundary check failed for {cid}: {sec}")

    lb_iso = rpc.call("cage.loopback_isolation_probe", {"listen_netns": "netns-a", "probe_netns": "netns-b", "port": 8910})
    if not (lb_iso.get("same_ns_reachable") and lb_iso.get("cross_ns_refused") and lb_iso.get("root_ns_refused")):
        errors.append(f"Loopback isolation probe failed: {lb_iso}")

    udp_rej_a, udp_code_a = probe_socks5_udp_associate_rejected("127.0.0.1", int(gw_a["local_proxy_port"]))
    udp_rej_b, udp_code_b = probe_socks5_udp_associate_rejected("127.0.0.1", int(gw_b["local_proxy_port"]))
    if not udp_rej_a or udp_code_a != 0x07:
        errors.append(f"cage-a local SOCKS5 did not reject UDP ASSOCIATE with 0x07 (got {(udp_rej_a, udp_code_a)})")
    if not udp_rej_b or udp_code_b != 0x07:
        errors.append(f"cage-b local SOCKS5 did not reject UDP ASSOCIATE with 0x07 (got {(udp_rej_b, udp_code_b)})")

    balloon_res = rpc.call("engine.set_balloon", {"target_memory_mb": 1024})
    if int(balloon_res.get("balloon_target_mb", 0)) != 1024:
        errors.append(f"engine.set_balloon(1024) mismatch: {balloon_res}")
    _ = rpc.call("engine.set_balloon", {"target_memory_mb": 2048})

    vz_pid = find_vz_pid(rootfs_path)
    if not vz_pid:
        errors.append(f"Could not find com.apple.Virtualization.VirtualMachine PID holding {rootfs_path}")

    # ------------------------------------------------------------------
    # Phase B: Dual-End (Host Web SOCKS5 + Host Web HTTP + Guest CLI netns) Concurrent Same-Origin Routing
    # Run dedicated Web pool (16 workers) and Guest CLI pool (8 workers) simultaneously so Web & CLI
    # overlap 100% in time without starving Guest PID 1 CPython's preexec_fn fork lock past resolv.conf 1s timeout.
    # ------------------------------------------------------------------
    req_per_channel = 5 if live_mode else 12
    max_t = 12 if live_mode else 4

    with (
        concurrent.futures.ThreadPoolExecutor(max_workers=16) as web_pool,
        concurrent.futures.ThreadPoolExecutor(max_workers=6 if live_mode else 8) as cli_pool,
    ):
        futures_map: dict[str, list[concurrent.futures.Future]] = {
            "a_web_socks5": [],
            "a_web_http": [],
            "a_web_connect": [],
            "a_cli_netns": [],
            "b_web_socks5": [],
            "b_web_http": [],
            "b_web_connect": [],
            "b_cli_netns": [],
        }
        for i in range(req_per_channel):
            futures_map["a_web_socks5"].append(
                web_pool.submit(host_curl_probe, gw_a["socks5h_proxy_url"], target_url, max_t, False)
            )
            futures_map["a_web_http"].append(
                web_pool.submit(host_curl_probe, gw_a["http_proxy_url"], target_url, max_t, False)
            )
            futures_map["b_web_socks5"].append(
                web_pool.submit(host_curl_probe, gw_b["socks5h_proxy_url"], target_url, max_t, False)
            )
            futures_map["b_web_http"].append(
                web_pool.submit(host_curl_probe, gw_b["http_proxy_url"], target_url, max_t, False)
            )
            if not live_mode and i < 4:
                # Explicitly test HTTP CONNECT tunneling (--proxytunnel) alongside plain HTTP proxy forwarding
                futures_map["a_web_connect"].append(
                    web_pool.submit(host_curl_probe, gw_a["http_proxy_url"], target_url, max_t, True)
                )
                futures_map["b_web_connect"].append(
                    web_pool.submit(host_curl_probe, gw_b["http_proxy_url"], target_url, max_t, True)
                )
            futures_map["a_cli_netns"].append(
                cli_pool.submit(guest_curl_probe, "cage-a", target_url, max_t)
            )
            futures_map["b_cli_netns"].append(
                cli_pool.submit(guest_curl_probe, "cage-b", target_url, max_t)
            )

        dns_qname = "o-o.myaddr.l.google.com" if live_mode else "pop.dns.cage.test"
        fut_dns_a = cli_pool.submit(guest_dns_txt_probe, "cage-a", dns_qname)
        fut_dns_b = cli_pool.submit(guest_dns_txt_probe, "cage-b", dns_qname)

        results = {k: [f.result() for f in flist] for k, flist in futures_map.items()}
        dns_res_a = fut_dns_a.result()
        dns_res_b = fut_dns_b.result()

    host_socks_routing = lsof_ip_sockets(host_pid)
    vz_socks_routing = lsof_ip_sockets(vz_pid) if vz_pid else []

    dns_txt_a = (dns_res_a.get("stdout") or "").strip()
    dns_txt_b = (dns_res_b.get("stdout") or "").strip()
    if dns_res_a.get("exit_code") != 0 or not dns_txt_a:
        errors.append(f"cage-a Guest UDP:53->TCP:53 DNS TXT query failed: {dns_res_a}")
    if dns_res_b.get("exit_code") != 0 or not dns_txt_b:
        errors.append(f"cage-b Guest UDP:53->TCP:53 DNS TXT query failed: {dns_res_b}")

    group_a_all = results["a_web_socks5"] + results["a_web_http"] + results["a_web_connect"] + results["a_cli_netns"]
    group_b_all = results["b_web_socks5"] + results["b_web_http"] + results["b_web_connect"] + results["b_cli_netns"]

    if not live_mode:
        bad_a = [
            r for r in group_a_all
            if r["rc"] != 0
            or r["country"] != "IN"
            or r["ip"] != "103.21.244.10"
            or r["dns_pop"] != "BOM-India"
            or r["cage_route"] != "proxy-a"
        ]
        bad_b = [
            r for r in group_b_all
            if r["rc"] != 0
            or r["country"] != "US"
            or r["ip"] != "104.28.14.20"
            or r["dns_pop"] != "LAX-UnitedStates"
            or r["cage_route"] != "proxy-b"
        ]
        if bad_a:
            errors.append(f"Cage A Web+CLI had {len(bad_a)}/{len(group_a_all)} mismatched responses (sample={bad_a[0]})")
        if bad_b:
            errors.append(f"Cage B Web+CLI had {len(bad_b)}/{len(group_b_all)} mismatched responses (sample={bad_b[0]})")
        if "country=IN" not in dns_txt_a or "dns_pop=BOM-India" not in dns_txt_a or "dns_transport=tcp" not in dns_txt_a:
            errors.append(f"Cage A DNS TXT attribution mismatch: {dns_txt_a!r}")
        if "country=US" not in dns_txt_b or "dns_pop=LAX-UnitedStates" not in dns_txt_b or "dns_transport=tcp" not in dns_txt_b:
            errors.append(f"Cage B DNS TXT attribution mismatch: {dns_txt_b!r}")

        # Verify Guest tun0 DNS-response reverse cache -> upstream SOCKS5 ATYP=0x03 domain upgrade,
        # strict cross-cage cache isolation, and raw unresolved IPv4 ATYP=0x01 passthrough:
        bad_cli_atyp_a = [
            r for r in results["a_cli_netns"]
            if r.get("socks_atyp") != "domain" or r.get("socks_target_host") != "whoami.cage.test"
        ]
        bad_cli_atyp_b = [
            r for r in results["b_cli_netns"]
            if r.get("socks_atyp") != "domain" or r.get("socks_target_host") != "whoami.cage.test"
        ]
        if bad_cli_atyp_a or bad_cli_atyp_b:
            errors.append(
                f"Expected Guest tun0 domain queries to upgrade upstream SOCKS5 to ATYP=0x03 'whoami.cage.test': "
                f"badA={bad_cli_atyp_a[:1]}, badB={bad_cli_atyp_b[:1]}"
            )

        cloudcode_a = guest_curl_probe("cage-a", "http://daily-cloudcode-pa.googleapis.com/json", 4)
        if (
            cloudcode_a["rc"] != 0
            or cloudcode_a.get("socks_atyp") != "domain"
            or cloudcode_a.get("socks_target_host") != "daily-cloudcode-pa.googleapis.com"
        ):
            errors.append(
                f"Cage A failed ATYP=0x03 upgrade for daily-cloudcode-pa.googleapis.com: {cloudcode_a}"
            )

        # Cage B never resolved any domain to 198.18.100.10 (Cage B's mock DNS resolves to 198.18.100.20),
        # so curling raw 198.18.100.10 in Cage B MUST remain ATYP=0x01 ipv4 (0 cross-cage DNS cache leak)!
        cross_raw_b = guest_curl_probe("cage-b", "http://198.18.100.10/json", 4)
        if (
            cross_raw_b["rc"] != 0
            or cross_raw_b.get("socks_atyp") != "ipv4"
            or cross_raw_b.get("socks_target_host") != "198.18.100.10"
        ):
            errors.append(
                f"Cross-cage reverse-DNS cache leak detected in Cage B for 198.18.100.10: {cross_raw_b}"
            )

        # Unresolved raw IPv4 literal in Cage A MUST also pass through as ATYP=0x01 ipv4
        raw_ip_a = guest_curl_probe("cage-a", "http://198.18.200.99/json", 4)
        if (
            raw_ip_a["rc"] != 0
            or raw_ip_a.get("socks_atyp") != "ipv4"
            or raw_ip_a.get("socks_target_host") != "198.18.200.99"
        ):
            errors.append(
                f"Unresolved raw IPv4 literal did not remain ATYP=0x01 in Cage A: {raw_ip_a}"
            )
    else:
        failed_a = [r for r in group_a_all if r["rc"] != 0 or not r["ip"]]
        failed_b = [r for r in group_b_all if r["rc"] != 0 or not r["ip"]]
        if failed_a:
            errors.append(f"Live Cage A Web+CLI had {len(failed_a)} failed probes: {failed_a[0]}")
        if failed_b:
            errors.append(f"Live Cage B Web+CLI had {len(failed_b)} failed probes: {failed_b[0]}")
        web_ips_a = {r["ip"] for r in (results["a_web_socks5"] + results["a_web_http"]) if r["ip"]}
        cli_ips_a = {r["ip"] for r in results["a_cli_netns"] if r["ip"]}
        web_ips_b = {r["ip"] for r in (results["b_web_socks5"] + results["b_web_http"]) if r["ip"]}
        cli_ips_b = {r["ip"] for r in results["b_cli_netns"] if r["ip"]}
        if not (web_ips_a & cli_ips_a):
            errors.append(f"Live Cage A Web exit IPs {web_ips_a} did not match CLI exit IPs {cli_ips_a}")
        if not (web_ips_b & cli_ips_b):
            errors.append(f"Live Cage B Web exit IPs {web_ips_b} did not match CLI exit IPs {cli_ips_b}")
        if (web_ips_a | cli_ips_a) & (web_ips_b | cli_ips_b):
            errors.append(f"Live cross-contamination between Cage A and Cage B exit IPs!")

    # ------------------------------------------------------------------
    # Phase C: Dual-End Synchronized Kill Switch (<100ms) + Active Long-Connection Instant Severing
    # ------------------------------------------------------------------
    # 1. Establish active long-lived connections on BOTH Host Web local port AND Guest netns BEFORE Kill Switch!
    def open_host_long_stream(local_port: int) -> tuple[socket.socket, bytes]:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.settimeout(6.0)
        s.connect(("127.0.0.1", local_port))
        if not live_mode:
            req = (
                "CONNECT whoami.cage.test:80 HTTP/1.1\r\nHost: whoami.cage.test:80\r\n\r\n"
            ).encode("ascii")
            s.sendall(req)
            resp = b""
            while b"\r\n\r\n" not in resp:
                chunk = s.recv(1024)
                if not chunk:
                    raise RuntimeError("EOF during HTTP CONNECT handshake for long stream")
                resp += chunk
            if b" 200 " not in resp.splitlines()[0]:
                raise RuntimeError(f"Unexpected CONNECT status: {resp!r}")
            s.sendall(b"GET /stream HTTP/1.1\r\nHost: whoami.cage.test\r\n\r\n")
            first_chunk = s.recv(1024)
            if not first_chunk or b"200 OK" not in first_chunk:
                raise RuntimeError(f"Did not receive streaming 200 OK header: {first_chunk!r}")
            return s, first_chunk
        else:
            # In live mode, open SOCKS5h tunnel to 1.1.1.1:80 with HTTP/1.1 keep-alive
            target = b"1.1.1.1"
            s.sendall(b"\x05\x01\x00")
            assert s.recv(2) == b"\x05\x00"
            s.sendall(b"\x05\x01\x00\x03" + bytes([len(target)]) + target + struct.pack("!H", 80))
            rep = s.recv(10)
            if len(rep) < 2 or rep[1] != 0x00:
                raise RuntimeError(f"Live SOCKS5 CONNECT failed: {rep!r}")
            s.sendall(b"HEAD / HTTP/1.1\r\nHost: 1.1.1.1\r\nConnection: keep-alive\r\n\r\n")
            first_chunk = s.recv(1024)
            if not first_chunk:
                raise RuntimeError("Empty response on live keep-alive stream")
            return s, first_chunk

    host_stream_a, _ = open_host_long_stream(int(gw_a["local_proxy_port"]))
    host_stream_b, _ = open_host_long_stream(int(gw_b["local_proxy_port"]))

    # Also start an active long-lived stream inside Guest netns-a so vsock tunnel has an established connection
    rpc.call("cage.exec", {"cage_id": "cage-a", "argv": ["rm", "-f", "/tmp/ks_stream_a.ready"], "timeout_s": 3.0})
    guest_long_result: dict = {}

    def run_guest_long_stream_a() -> None:
        guest_py = (
            "import socket, sys\n"
            "s = socket.create_connection(('198.18.100.10', 80), timeout=4.0)\n"
            "s.sendall(b'GET /stream HTTP/1.1\\r\\nHost: whoami.cage.test\\r\\n\\r\\n')\n"
            "first = s.recv(512)\n"
            "if not first:\n"
            "    sys.exit(3)\n"
            "open('/tmp/ks_stream_a.ready', 'w').write('ready\\n')\n"
            "s.settimeout(10.0)\n"
            "while True:\n"
            "    try:\n"
            "        d = s.recv(1024)\n"
            "        if not d:\n"
            "            break\n"
            "    except OSError:\n"
            "        break\n"
            "s.close()\n"
            "print('GUEST_STREAM_SEVERED')\n"
        ) if not live_mode else (
            "import socket, sys\n"
            "s = socket.create_connection(('1.1.1.1', 80), timeout=8.0)\n"
            "s.sendall(b'HEAD / HTTP/1.1\\r\\nHost: 1.1.1.1\\r\\nConnection: keep-alive\\r\\n\\r\\n')\n"
            "if not s.recv(512):\n"
            "    sys.exit(3)\n"
            "open('/tmp/ks_stream_a.ready', 'w').write('ready\\n')\n"
            "s.settimeout(12.0)\n"
            "while True:\n"
            "    try:\n"
            "        if not s.recv(512):\n"
            "            break\n"
            "    except OSError:\n"
            "        break\n"
            "s.close()\n"
            "print('GUEST_STREAM_SEVERED')\n"
        )
        res, _ = rpc_oneshot(
            "cage.exec",
            {"cage_id": "cage-a", "argv": ["python3", "-c", guest_py], "timeout_s": 12.0},
            timeout_s=15.0,
        )
        guest_long_result["exec"] = res

    guest_stream_thread = threading.Thread(target=run_guest_long_stream_a, daemon=True)
    guest_stream_thread.start()

    # Wait until Guest netns-a stream has received its initial HTTP payload AND Cage A has >=1 active local + vsock sessions
    deadline_active = time.monotonic() + (8.0 if live_mode else 3.0)
    guest_ready_confirmed = False
    while time.monotonic() < deadline_active:
        chk = rpc.call("cage.exec", {"cage_id": "cage-a", "argv": ["test", "-f", "/tmp/ks_stream_a.ready"], "timeout_s": 2.0})
        if chk.get("exit_code") == 0:
            st_now = rpc.call("engine.status", {"include_guest_ping": False})
            pre_ks_cages = {c["cage_id"]: c for c in st_now["cages"]}
            m_a = pre_ks_cages.get("cage-a", {}).get("metrics", {})
            if int(m_a.get("activeLocalSessions", 0)) >= 1 and int(m_a.get("activeVsockSessions", 0)) >= 1:
                guest_ready_confirmed = True
                break
        time.sleep(0.03)
    if not guest_ready_confirmed:
        errors.append("Timed out waiting for Guest netns-a long-lived stream ready barrier")

    # Monitor exact wall-clock severing latency from the moment cage.set_kill_switch is dispatched!
    host_stream_sever_ms_box: list[float] = []
    ks_dispatch_t0_box: list[float] = [0.0]

    def wait_host_stream_a_severed() -> None:
        host_stream_a.settimeout(3.0)
        while True:
            try:
                data = host_stream_a.recv(4096)
                if not data:
                    break
            except OSError:
                break
        t_end = time.monotonic()
        t_start = ks_dispatch_t0_box[0]
        if t_start > 0:
            host_stream_sever_ms_box.append(max(0.0, (t_end - t_start) * 1000.0))
        else:
            host_stream_sever_ms_box.append(0.0)

    host_wait_thread = threading.Thread(target=wait_host_stream_a_severed, daemon=True)
    host_wait_thread.start()

    ks_dispatch_t0 = time.monotonic()
    ks_dispatch_t0_box[0] = ks_dispatch_t0
    ks_on_res = rpc.call("cage.set_kill_switch", {"cage_id": "cage-a", "engaged": True})
    ks_rpc_elapsed_ms = (time.monotonic() - ks_dispatch_t0) * 1000.0

    host_wait_thread.join(timeout=2.0)
    guest_stream_thread.join(timeout=2.0)
    guest_stream_sever_wall_ms = (time.monotonic() - ks_dispatch_t0) * 1000.0

    try:
        host_stream_a.close()
    except Exception:
        pass

    if not host_stream_sever_ms_box:
        errors.append("Active Host long-lived connection on cage-a was NOT severed by Kill Switch!")
    else:
        if host_stream_sever_ms_box[0] >= 100.0:
            errors.append(
                f"Active Host long-lived connection severing took {host_stream_sever_ms_box[0]:.2f}ms (limit < 100.0ms)"
            )

    if guest_stream_thread.is_alive() or "GUEST_STREAM_SEVERED" not in (guest_long_result.get("exec", {}).get("stdout") or ""):
        errors.append(f"Active Guest netns-a long-lived connection was NOT severed cleanly: {guest_long_result}")
    elif guest_stream_sever_wall_ms >= 100.0:
        errors.append(
            f"Active Guest netns-a long-lived connection severing took {guest_stream_sever_wall_ms:.2f}ms (limit < 100.0ms)"
        )

    if int(ks_on_res.get("severed_local_sessions", 0)) < 1 or int(ks_on_res.get("severed_vsock_sessions", 0)) < 1:
        errors.append(f"Expected Kill Switch to sever >=1 local and >=1 vsock active session, got {ks_on_res}")

    # Verify Cage B's active long-lived stream survived Kill Switch A unscathed!
    if not live_mode:
        host_stream_b.settimeout(1.5)
        surviving_chunk_b = host_stream_b.recv(1024)
        if not surviving_chunk_b or b'"country":"US"' not in surviving_chunk_b:
            errors.append(f"Sibling Cage B active long-lived stream disrupted during Kill Switch A: {surviving_chunk_b!r}")
    try:
        host_stream_b.close()
    except Exception:
        pass

    # 2. Probe new connections on Cage A (Host SOCKS5 + Host HTTP + Guest netns-a) -> ALL must fail in <100ms!
    ks_host_socks_probes = [
        host_curl_probe(gw_a["socks5h_proxy_url"], target_url, max_time_s=2.0)
        for _ in range(4)
    ]
    ks_host_http_probes = [
        host_curl_probe(gw_a["http_proxy_url"], target_url, max_time_s=2.0)
        for _ in range(4)
    ]
    ks_guest_urls = (
        ["https://1.1.1.1", "https://ipinfo.io/json"]
        if live_mode
        else ["http://198.18.100.10/json", "http://whoami.cage.test/json", "http://198.18.100.10/json"]
    )
    ks_guest_probes = [guest_curl_probe("cage-a", u, max_time_s=2) for u in ks_guest_urls]
    ks_guest_dns_res, _ = rpc_oneshot(
        "cage.exec",
        {"cage_id": "cage-a", "argv": ["getent", "ahostsv4", "whoami.cage.test"], "timeout_s": 3.0},
    )
    ks_guest_probes.append(
        {
            "rc": int(ks_guest_dns_res.get("exit_code", 0)),
            "elapsed_ms": float(ks_guest_dns_res.get("elapsed_ms", 9999.0)),
            "body": (ks_guest_dns_res.get("stdout") or "").strip(),
        }
    )

    for label, plist in (
        ("Host SOCKS5", ks_host_socks_probes),
        ("Host HTTP", ks_host_http_probes),
        ("Guest netns-a", ks_guest_probes),
    ):
        for idx, p in enumerate(plist):
            if p["rc"] == 0:
                errors.append(f"Kill Switch LEAK on Cage A {label} probe #{idx}: {p}")
            if p["elapsed_ms"] >= 100.0:
                errors.append(
                    f"Kill Switch latency {p['elapsed_ms']:.2f}ms on Cage A {label} probe #{idx} exceeded 100.0ms"
                )

    # Simultaneously verify Cage B Web (SOCKS5 + HTTP) + Guest netns-b stay 100% online
    ks_b_survivors = [
        host_curl_probe(gw_b["socks5h_proxy_url"], target_url, max_time_s=max_t),
        host_curl_probe(gw_b["http_proxy_url"], target_url, max_time_s=max_t),
        guest_curl_probe("cage-b", target_url, max_time_s=max_t),
        guest_curl_probe("cage-b", target_url, max_time_s=max_t),
    ]
    for idx, p in enumerate(ks_b_survivors):
        if p["rc"] != 0:
            errors.append(f"Sibling Cage B probe #{idx} failed during Kill Switch A: {p}")
        if not live_mode and (p["country"] != "US" or p["ip"] != "104.28.14.20"):
            errors.append(f"Sibling Cage B probe #{idx} identity mismatch during Kill Switch A: {p}")

    host_socks_ks = lsof_ip_sockets(host_pid)
    vz_socks_ks = lsof_ip_sockets(vz_pid) if vz_pid else []

    # ------------------------------------------------------------------
    # Phase D: Zero-Restart Hot Recovery + Dynamic Upstream Hot-Swap + Socket Zero-Leak Audit
    # ------------------------------------------------------------------
    ks_off_res = rpc.call("cage.set_kill_switch", {"cage_id": "cage-a", "engaged": False})
    if ks_off_res.get("kill_switch_engaged") is not False:
        errors.append(f"Failed to disengage Kill Switch A: {ks_off_res}")

    rec_web_socks = host_curl_probe(gw_a["socks5h_proxy_url"], target_url, max_time_s=max_t)
    rec_web_http = host_curl_probe(gw_a["http_proxy_url"], target_url, max_time_s=max_t)
    rec_cli = guest_curl_probe("cage-a", target_url, max_time_s=max_t)

    for label, p in (("Web SOCKS5", rec_web_socks), ("Web HTTP", rec_web_http), ("CLI netns-a", rec_cli)):
        if p["rc"] != 0:
            errors.append(f"Hot recovery failed on Cage A {label}: {p}")
        elif not live_mode and (p["country"] != "IN" or p["ip"] != "103.21.244.10"):
            errors.append(f"Hot recovery wrong identity on Cage A {label}: {p}")

    # Test dynamic upstream hot-swap on cage-a (switch IN -> US -> IN without changing local_proxy_port!)
    rebound_a = rpc.call("cage.bind_gateway", {"cage_id": "cage-a", "upstream_proxy": proxy_url_b})
    if rebound_a["local_proxy_port"] != gw_a["local_proxy_port"]:
        errors.append(f"Hot-updating cage-a upstream unexpectedly changed local_proxy_port: {gw_a} -> {rebound_a}")
    swapped_web = host_curl_probe(gw_a["socks5h_proxy_url"], target_url, max_time_s=max_t)
    swapped_cli = guest_curl_probe("cage-a", target_url, max_time_s=max_t)
    if swapped_web["rc"] != 0 or swapped_cli["rc"] != 0:
        errors.append(f"Dynamic upstream hot-swap probes failed: web={swapped_web}, cli={swapped_cli}")
    if not live_mode and (swapped_web["country"] != "US" or swapped_cli["country"] != "US"):
        errors.append(f"Dynamic upstream hot-swap did not route to new upstream: web={swapped_web}, cli={swapped_cli}")

    # Restore cage-a back to proxy_url_a and also test dynamic bind/unbind of a 3rd cage (`cage-c`)
    _ = rpc.call("cage.bind_gateway", {"cage_id": "cage-a", "upstream_proxy": proxy_url_a})
    gw_c = rpc.call("cage.bind_gateway", {"cage_id": "cage-c", "upstream_proxy": proxy_url_a})
    unbind_c = rpc.call("cage.unbind_gateway", {"cage_id": "cage-c"})
    if not unbind_c.get("unbound"):
        errors.append(f"cage.unbind_gateway(cage-c) failed: {unbind_c}")
    after_unbind_c = host_curl_probe(gw_c["socks5h_proxy_url"], target_url, max_time_s=1.5)
    if after_unbind_c["rc"] == 0:
        errors.append(f"Unbound cage-c local port still accepted proxy requests: {after_unbind_c}")

    # ------------------------------------------------------------------
    # Phase E: High-Concurrency Keep-Alive Anti-Deadlock Stress Regression
    #   1) Establish & hold 80 active Keep-Alive long connections (>> 64 macOS GCD global thread pool cap)
    #   2) While all 80 remain alive, fire 20 concurrent new HTTP/HTTPS proxy requests -> ALL must succeed in <200ms (0 deadlock)
    #   3) Trigger Kill Switch -> ALL 80 active Keep-Alive long connections must sever in <100ms!
    # ------------------------------------------------------------------
    ka_local_port = int(gw_a["local_proxy_port"])
    ka_hold_count = 80
    ka_burst_count = 20
    ka_burst_budget_ms = 5000.0 if live_mode else 200.0

    def recv_http_response(sock: socket.socket) -> tuple[bytes, bytes]:
        buf = b""
        while b"\r\n\r\n" not in buf:
            chunk = sock.recv(4096)
            if not chunk:
                raise RuntimeError("EOF before HTTP response headers completed")
            buf += chunk
        hdr_end = buf.index(b"\r\n\r\n") + 4
        hdr_bytes = buf[:hdr_end]
        body_bytes = buf[hdr_end:]
        content_len = 0
        is_head = False
        for ln in hdr_bytes.decode("iso-8859-1", "replace").split("\r\n"):
            if ln.lower().startswith("content-length:"):
                content_len = int(ln.split(":", 1)[1].strip())
        while len(body_bytes) < content_len:
            chunk = sock.recv(4096)
            if not chunk:
                raise RuntimeError("EOF before HTTP response body completed")
            body_bytes += chunk
        return hdr_bytes, body_bytes[:content_len]

    def open_keepalive_long_conn(idx: int) -> socket.socket:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        s.settimeout(6.0 if live_mode else 2.5)
        s.connect(("127.0.0.1", ka_local_port))
        use_http_connect = (idx % 2 == 0)
        dst_host = "1.1.1.1" if live_mode else "whoami.cage.test"
        dst_port = 80

        if use_http_connect:
            connect_req = (
                f"CONNECT {dst_host}:{dst_port} HTTP/1.1\r\n"
                f"Host: {dst_host}:{dst_port}\r\n"
                f"Proxy-Connection: keep-alive\r\n\r\n"
            ).encode("ascii")
            s.sendall(connect_req)
            c_hdr, _ = recv_http_response(s)
            if b" 200 " not in c_hdr.splitlines()[0]:
                s.close()
                raise RuntimeError(f"Keep-Alive CONNECT #{idx} rejected: {c_hdr!r}")
        else:
            host_b = dst_host.encode("ascii")
            s.sendall(b"\x05\x01\x00")
            if s.recv(2) != b"\x05\x00":
                s.close()
                raise RuntimeError(f"Keep-Alive SOCKS5 greeting #{idx} failed")
            s.sendall(b"\x05\x01\x00\x03" + bytes([len(host_b)]) + host_b + struct.pack("!H", dst_port))
            rep = s.recv(10)
            if len(rep) < 2 or rep[1] != 0x00:
                s.close()
                raise RuntimeError(f"Keep-Alive SOCKS5 CONNECT #{idx} failed: {rep!r}")

        if not live_mode:
            s.sendall(
                b"GET /json HTTP/1.1\r\n"
                b"Host: whoami.cage.test\r\n"
                b"Connection: keep-alive\r\n\r\n"
            )
            r_hdr, r_body = recv_http_response(s)
            if b" 200 " not in r_hdr.splitlines()[0]:
                s.close()
                raise RuntimeError(f"Keep-Alive GET /json #{idx} bad status: {r_hdr!r}")
            parsed_ka = json.loads(r_body.decode("utf-8"))
            if parsed_ka.get("country") != "IN":
                s.close()
                raise RuntimeError(f"Keep-Alive #{idx} unexpected identity: {parsed_ka}")
        else:
            s.sendall(
                b"HEAD / HTTP/1.1\r\n"
                b"Host: 1.1.1.1\r\n"
                b"Connection: keep-alive\r\n\r\n"
            )
            buf = b""
            while b"\r\n\r\n" not in buf:
                chunk = s.recv(1024)
                if not chunk:
                    s.close()
                    raise RuntimeError(f"Live Keep-Alive HEAD #{idx} EOF")
                buf += chunk
        return s

    keepalive_sockets: list[socket.socket] = []
    ka_sel = selectors.DefaultSelector()
    ka_burst_max_ms = -1.0
    ka_burst_wall_ms = -1.0
    ks80_sever_wall_ms = -1.0
    ks80_severed_sessions = 0

    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=32) as ka_open_pool:
            ka_futs = [ka_open_pool.submit(open_keepalive_long_conn, idx) for idx in range(ka_hold_count)]
            for idx, fut in enumerate(ka_futs):
                try:
                    keepalive_sockets.append(fut.result())
                except Exception as exc:
                    errors.append(f"Failed establishing Keep-Alive connection #{idx}/{ka_hold_count}: {exc}")

        if len(keepalive_sockets) == ka_hold_count:
            for idx, sk in enumerate(keepalive_sockets):
                sk.setblocking(False)
                ka_sel.register(sk, selectors.EVENT_READ, data=idx)

            # Confirm 0 premature disconnects across all 80 Keep-Alive tunnels AND >=80 activeLocalSessions in engine
            premature_events = ka_sel.select(timeout=0.0)
            if premature_events:
                errors.append(f"{len(premature_events)}/{ka_hold_count} Keep-Alive tunnels closed prematurely before burst")

            ka_status = rpc.call("engine.status", {"include_guest_ping": False})
            ka_cages = {c["cage_id"]: c for c in ka_status.get("cages", [])}
            ka_active_local = int(ka_cages.get("cage-a", {}).get("metrics", {}).get("activeLocalSessions", 0))
            if ka_active_local < ka_hold_count:
                errors.append(
                    f"Expected >= {ka_hold_count} activeLocalSessions on cage-a while holding Keep-Alive pool, got {ka_active_local}"
                )

            # Fire 20 concurrent new proxy requests (CONNECT tunnel + SOCKS5h tunnel + HTTP proxy forward) simultaneously!
            burst_barrier = threading.Barrier(ka_burst_count)

            def run_concurrent_burst_request(b_idx: int) -> dict:
                burst_barrier.wait(timeout=3.0)
                t0 = time.monotonic()
                s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
                s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                s.settimeout(5.0 if live_mode else 1.0)
                try:
                    s.connect(("127.0.0.1", ka_local_port))
                    mode = b_idx % 3
                    dst_host = "1.1.1.1" if live_mode else "whoami.cage.test"
                    if mode == 0:
                        # HTTPS/HTTP CONNECT tunnel
                        s.sendall(
                            f"CONNECT {dst_host}:80 HTTP/1.1\r\nHost: {dst_host}:80\r\n\r\n".encode("ascii")
                        )
                        ch, _ = recv_http_response(s)
                        if b" 200 " not in ch.splitlines()[0]:
                            return {"ok": False, "elapsed_ms": (time.monotonic() - t0) * 1000.0, "err": f"CONNECT {ch!r}"}
                        if not live_mode:
                            s.sendall(b"GET /json HTTP/1.1\r\nHost: whoami.cage.test\r\nConnection: close\r\n\r\n")
                            rh, rb = recv_http_response(s)
                            data = json.loads(rb.decode("utf-8"))
                            ok = (b" 200 " in rh.splitlines()[0] and data.get("country") == "IN")
                        else:
                            s.sendall(b"HEAD / HTTP/1.1\r\nHost: 1.1.1.1\r\nConnection: close\r\n\r\n")
                            ok = bool(s.recv(512))
                    elif mode == 1:
                        # SOCKS5h tunnel
                        hb = dst_host.encode("ascii")
                        s.sendall(b"\x05\x01\x00")
                        if s.recv(2) != b"\x05\x00":
                            return {"ok": False, "elapsed_ms": (time.monotonic() - t0) * 1000.0, "err": "SOCKS5 greet"}
                        s.sendall(b"\x05\x01\x00\x03" + bytes([len(hb)]) + hb + struct.pack("!H", 80))
                        rep = s.recv(10)
                        if len(rep) < 2 or rep[1] != 0x00:
                            return {"ok": False, "elapsed_ms": (time.monotonic() - t0) * 1000.0, "err": f"SOCKS5 {rep!r}"}
                        if not live_mode:
                            s.sendall(b"GET /json HTTP/1.1\r\nHost: whoami.cage.test\r\nConnection: close\r\n\r\n")
                            rh, rb = recv_http_response(s)
                            data = json.loads(rb.decode("utf-8"))
                            ok = (b" 200 " in rh.splitlines()[0] and data.get("country") == "IN")
                        else:
                            s.sendall(b"HEAD / HTTP/1.1\r\nHost: 1.1.1.1\r\nConnection: close\r\n\r\n")
                            ok = bool(s.recv(512))
                    else:
                        # Plain HTTP proxy forward
                        if not live_mode:
                            s.sendall(
                                b"GET http://whoami.cage.test/json HTTP/1.1\r\n"
                                b"Host: whoami.cage.test\r\n"
                                b"Connection: close\r\n\r\n"
                            )
                            rh, rb = recv_http_response(s)
                            data = json.loads(rb.decode("utf-8"))
                            ok = (b" 200 " in rh.splitlines()[0] and data.get("country") == "IN")
                        else:
                            s.sendall(
                                b"HEAD http://1.1.1.1/ HTTP/1.1\r\n"
                                b"Host: 1.1.1.1\r\n"
                                b"Connection: close\r\n\r\n"
                            )
                            ok = bool(s.recv(512))
                    return {"ok": ok, "elapsed_ms": (time.monotonic() - t0) * 1000.0, "err": None if ok else "bad payload"}
                except Exception as exc:
                    return {"ok": False, "elapsed_ms": (time.monotonic() - t0) * 1000.0, "err": str(exc)}
                finally:
                    s.close()

            t_burst0 = time.monotonic()
            with concurrent.futures.ThreadPoolExecutor(max_workers=ka_burst_count) as burst_pool:
                burst_futs = [burst_pool.submit(run_concurrent_burst_request, i) for i in range(ka_burst_count)]
                burst_results = [f.result() for f in burst_futs]
            ka_burst_wall_ms = (time.monotonic() - t_burst0) * 1000.0
            ka_burst_max_ms = max(r["elapsed_ms"] for r in burst_results)
            burst_failures = [r for r in burst_results if not r["ok"]]

            if burst_failures:
                errors.append(
                    f"High-concurrency anti-deadlock burst ({ka_burst_count} new reqs while {ka_hold_count} Keep-Alive active) had {len(burst_failures)} failures: {burst_failures[0]}"
                )
            if ka_burst_max_ms >= ka_burst_budget_ms:
                errors.append(
                    f"High-concurrency anti-deadlock burst max request latency {ka_burst_max_ms:.2f}ms exceeded < {ka_burst_budget_ms:.1f}ms budget (wall={ka_burst_wall_ms:.2f}ms)"
                )

            # Confirm all 80 Keep-Alive tunnels are STILL alive right after the 20-request burst
            post_burst_premature = ka_sel.select(timeout=0.0)
            if post_burst_premature:
                errors.append(
                    f"{len(post_burst_premature)}/{ka_hold_count} Keep-Alive tunnels dropped during 20-request concurrent burst"
                )

            # Trigger Kill Switch and assert ALL 80 active Keep-Alive tunnels sever in < 100ms!
            remaining_ka_indices = set(range(ka_hold_count))
            ks80_t0 = time.monotonic()
            ks80_rpc_res = rpc.call("cage.set_kill_switch", {"cage_id": "cage-a", "engaged": True})
            ks80_severed_sessions = int(ks80_rpc_res.get("severed_local_sessions", 0))

            ks80_deadline = ks80_t0 + 1.5
            while remaining_ka_indices and time.monotonic() < ks80_deadline:
                wait_left = max(0.0, ks80_deadline - time.monotonic())
                ready = ka_sel.select(timeout=min(0.05, wait_left))
                for key, _ in ready:
                    sk = key.fileobj
                    idx = key.data
                    severed_now = False
                    try:
                        chunk = sk.recv(1024)
                        if not chunk:
                            severed_now = True
                    except OSError:
                        severed_now = True
                    if severed_now:
                        try:
                            ka_sel.unregister(sk)
                        except Exception:
                            pass
                        remaining_ka_indices.discard(idx)

            ks80_sever_wall_ms = (time.monotonic() - ks80_t0) * 1000.0
            if remaining_ka_indices:
                errors.append(
                    f"Kill Switch left {len(remaining_ka_indices)}/{ka_hold_count} active Keep-Alive connections unsevered!"
                )
            elif ks80_sever_wall_ms >= 100.0:
                errors.append(
                    f"Kill Switch severing of {ka_hold_count} active Keep-Alive connections took {ks80_sever_wall_ms:.2f}ms (limit < 100.0ms)"
                )
            if ks80_severed_sessions < ka_hold_count:
                errors.append(
                    f"Expected Kill Switch to report >= {ka_hold_count} severed_local_sessions, got {ks80_rpc_res}"
                )
    finally:
        try:
            ka_sel.close()
        except Exception:
            pass
        for sk in keepalive_sockets:
            try:
                sk.close()
            except Exception:
                pass
        _ = rpc.call("cage.set_kill_switch", {"cage_id": "cage-a", "engaged": False})

    final_status = rpc.call("engine.status")

    # Host & Hypervisor IP Socket Zero-Leak Audit
    if vz_socks_routing or vz_socks_ks:
        errors.append(
            f"Hypervisor com.apple.Virtualization.VirtualMachine opened IP sockets! routing={vz_socks_routing}, ks={vz_socks_ks}"
        )

    if not live_mode:
        for phase_name, lines in (("routing", host_socks_routing), ("kill-switch", host_socks_ks)):
            non_loopback = [
                ln for ln in lines
                if "127.0.0.1:" not in ln and "[::1]:" not in ln
            ]
            if non_loopback:
                errors.append(
                    f"gulugulu-engine-host opened non-loopback sockets during {phase_name}: {non_loopback}"
                )
    else:
        for ln in host_socks_routing + host_socks_ks:
            if any(tok in ln for tok in ("198.18.100.", "ipinfo.io", ":53 ")):
                errors.append(f"Direct non-proxy escape socket detected on gulugulu-engine-host: {ln}")

    idle_fp = started.get("phys_footprint") or {}
    fp = final_status.get("phys_footprint") or {}
    cages_by_id = {c["cage_id"]: c for c in final_status.get("cages", [])}
    m_final_a = cages_by_id.get("cage-a", {}).get("metrics", {})
    m_final_b = cages_by_id.get("cage-b", {}).get("metrics", {})

    max_ks_web_socks_ms = max(p["elapsed_ms"] for p in ks_host_socks_probes)
    max_ks_web_http_ms = max(p["elapsed_ms"] for p in ks_host_http_probes)
    max_ks_guest_ms = max(p["elapsed_ms"] for p in ks_guest_probes)
    active_host_sever_ms = host_stream_sever_ms_box[0] if host_stream_sever_ms_box else -1.0

    summary_report = {
        "mode": "live" if live_mode else "mock",
        "cold_boot_seconds": cold_boot_s,
        "phys_footprint_mb": fp.get("total_phys_footprint_mb"),
        "daemon_footprint_mb": fp.get("daemon_phys_footprint_mb"),
        "vm_footprint_mb": fp.get("vm_service_phys_footprint_mb"),
        "cage_a": gw_a,
        "cage_b": gw_b,
        "concurrent_total_requests": len(group_a_all) + len(group_b_all),
        "kill_switch": {
            "rpc_sever_internal_ms": ks_on_res.get("sever_elapsed_ms"),
            "rpc_roundtrip_ms": ks_rpc_elapsed_ms,
            "active_host_stream_sever_ms": active_host_sever_ms,
            "active_guest_stream_sever_ms": guest_stream_sever_wall_ms,
            "max_new_host_socks5_reject_ms": max_ks_web_socks_ms,
            "max_new_host_http_reject_ms": max_ks_web_http_ms,
            "max_new_guest_netns_reject_ms": max_ks_guest_ms,
        },
        "high_concurrency_anti_deadlock": {
            "held_keepalive_connections": ka_hold_count,
            "concurrent_new_requests": ka_burst_count,
            "burst_max_request_ms": ka_burst_max_ms,
            "burst_wall_ms": ka_burst_wall_ms,
            "kill_switch_80_sever_wall_ms": ks80_sever_wall_ms,
            "kill_switch_80_severed_local_sessions": ks80_severed_sessions,
        },
        "vz_ip_sockets_count": len(vz_socks_routing) + len(vz_socks_ks),
        "host_routing_sockets_count": len(host_socks_routing),
        "host_ks_sockets_count": len(host_socks_ks),
    }
    with open(os.path.join(work_dir, "report_12.json"), "w", encoding="utf-8") as rf:
        json.dump(summary_report, rf, indent=2)

    print("----------------------------------------------------------------------")
    print(f"  Daemon & Socket       : gulugulu-engine-host PID={host_pid}, VZ PID={vz_pid}, Unix Socket 0600 OK")
    print(f"  Headless Cold Boot    : {cold_boot_s:.3f}s (limit < 1.500s) | VZ NICs=0 | VZ GPUs=0")
    print(f"  Host phys_footprint   : Idle={idle_fp.get('total_phys_footprint_mb', 0.0):.2f} MB (daemon={idle_fp.get('daemon_phys_footprint_mb', 0.0):.2f} MB + VZ={idle_fp.get('vm_service_phys_footprint_mb', 0.0):.2f} MB) | Active 2-Cage={fp.get('total_phys_footprint_mb', 0.0):.2f} MB")
    print(f"  Cage A Unified Gateway: Web 127.0.0.1:{gw_a['local_proxy_port']} (SOCKS5h + HTTP/CONNECT) + CLI vsock:{gw_a['vsock_port']} ({gw_a['netns']})")
    print(f"                          {len(group_a_all)}/{len(group_a_all)} Web+CLI concurrent OK | UDP ASSOCIATE rejected=0x{udp_code_a:02x} | DNS TXT: {dns_txt_a}")
    print(f"                          Metrics: local(socks5={m_final_a.get('localSocks5Requests')}, httpConnect={m_final_a.get('localHttpConnectRequests')}, httpFwd={m_final_a.get('localHttpForwardRequests')}), vsock={m_final_a.get('vsockAcceptedConnections')}, tcpDNS={m_final_a.get('udpDnsTranslatedQueries')}")
    print(f"  Cage B Unified Gateway: Web 127.0.0.1:{gw_b['local_proxy_port']} (SOCKS5h + HTTP/CONNECT) + CLI vsock:{gw_b['vsock_port']} ({gw_b['netns']})")
    print(f"                          {len(group_b_all)}/{len(group_b_all)} Web+CLI concurrent OK | UDP ASSOCIATE rejected=0x{udp_code_b:02x} | DNS TXT: {dns_txt_b}")
    print(f"                          Metrics: local(socks5={m_final_b.get('localSocks5Requests')}, httpConnect={m_final_b.get('localHttpConnectRequests')}, httpFwd={m_final_b.get('localHttpForwardRequests')}), vsock={m_final_b.get('vsockAcceptedConnections')}, tcpDNS={m_final_b.get('udpDnsTranslatedQueries')}")
    print(f"  Dual-End Kill Switch A: internal sever={ks_on_res.get('sever_elapsed_ms', 0.0):.3f}ms (RPC RTT={ks_rpc_elapsed_ms:.2f}ms)")
    print(f"                          Active long streams severed : Host Web={active_host_sever_ms:.2f}ms | Guest netns-a={guest_stream_sever_wall_ms:.2f}ms (< 100.0ms)")
    print(f"                          New requests physical block : Host SOCKS5 max={max_ks_web_socks_ms:.2f}ms | Host HTTP max={max_ks_web_http_ms:.2f}ms | Guest netns-a max={max_ks_guest_ms:.2f}ms (< 100.0ms)")
    print(f"                          Sibling Cage B continuity   : {len(ks_b_survivors)}/{len(ks_b_survivors)} Web+CLI requests + active stream 100% OK")
    print(f"  Hot Recovery & Swap   : Disengage A -> Web+CLI 100% restored | Dynamic upstream hot-swap (same local port) + cage-c unbind OK")
    print(f"  kqueue Anti-Deadlock  : {ka_hold_count} Keep-Alive tunnels held (>64 GCD cap) + {ka_burst_count} concurrent new reqs max={ka_burst_max_ms:.2f}ms (wall={ka_burst_wall_ms:.2f}ms < {ka_burst_budget_ms:.0f}ms) | 80-conn Kill Switch sever={ks80_sever_wall_ms:.2f}ms (< 100.0ms)")
    print(f"  Socket Zero-Leak Audit: VZ hypervisor IP sockets=0 | gulugulu-engine-host non-proxy escape sockets=0")
    print("----------------------------------------------------------------------")

    if errors:
        for e in errors:
            print(f"FAIL: {e}", file=sys.stderr)
        sys.exit(1)
finally:
    rpc.close()
PY

echo "==> [4/7] Verifying SIGTERM graceful shutdown (VM stop, proxy listeners closed, .sock cleanup)..."
VZ_PID_BEFORE="$(lsof -t "${RUNTIME_ENGINE_DIR}/rootfs.ext4" 2>/dev/null | tail -n 1 || true)"
kill -TERM "${HOST_PID}"
wait "${HOST_PID}"
HOST_EXIT_CODE=$?
HOST_PID=""

if [[ "${HOST_EXIT_CODE}" -ne 0 ]]; then
    echo "FAIL: gulugulu-engine-host exited with non-zero code ${HOST_EXIT_CODE} on SIGTERM" >&2
    cat "${DAEMON_LOG}" >&2 || true
    exit 1
fi
if [[ -e "${SOCK_PATH}" || -S "${SOCK_PATH}" ]]; then
    echo "FAIL: Unix Domain Socket ${SOCK_PATH} was not cleaned up on SIGTERM" >&2
    exit 1
fi
if [[ -n "${VZ_PID_BEFORE}" ]]; then
    for (( i=0; i<40; i++ )); do
        if ! kill -0 "${VZ_PID_BEFORE}" 2>/dev/null; then
            break
        fi
        sleep 0.05
    done
    if kill -0 "${VZ_PID_BEFORE}" 2>/dev/null; then
        echo "FAIL: Hypervisor process ${VZ_PID_BEFORE} still running after gulugulu-engine-host SIGTERM" >&2
        exit 1
    fi
fi
echo "    PASS: SIGTERM graceful exit (rc=0), VM stopped, and ${SOCK_PATH} cleaned up."

echo "==> [5/7] Confirming pristine .build/engine/manifest.json cache integrity after Step 1.2 run..."
make -C "${REPO_ROOT}" check-engine-cache

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [6/7] Running Step 1.1 regression (make verify-1.1 --skip-regression)..."
    make -C "${REPO_ROOT}" verify-1.1 VERIFY_ARGS=--skip-regression
    echo "==> [7/7] Running Step 0.2 regression (make verify-0.2)..."
    make -C "${REPO_ROOT}" verify-0.2
else
    echo "==> [6/7] Skipping Step 1.1 & Step 0.2 regressions (--skip-regression)."
    echo "==> [7/7] Done."
fi

echo "======================================================================"
echo " ALL STEP 1.2 & REGRESSION VERIFICATIONS PASSED"
echo "======================================================================"
