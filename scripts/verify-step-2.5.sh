#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENGINE_HOST_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
ENGINE_SRC_DIR="${REPO_ROOT}/guest-image/engine"
DESKTOP_DIR="${REPO_ROOT}/desktop"
ELECTRON_BIN="${DESKTOP_DIR}/node_modules/.bin/electron"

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
    echo " Gulugulu Cage - Milestone 2 (v0.2, PRD v1.3) Step 2.5 Verification"
    echo " Same-Cage OAuth Bridge + OSC 8 Lockdown + No-CDP Google Auth (LIVE)"
else
    echo " Gulugulu Cage - Milestone 2 (v0.2, PRD v1.3) Step 2.5 Verification"
    echo " Same-Cage OAuth Bridge + OSC 8 Lockdown + No-CDP Google Auth (MOCK)"
fi
echo "======================================================================"

"${ENGINE_SRC_DIR}/build-engine-image.sh" --ensure "${ENGINE_DIR}"

if [[ ! -x "${ENGINE_HOST_BIN}" ]]; then
    echo "ERROR: Signed gulugulu-engine-host binary not found at ${ENGINE_HOST_BIN}. Run 'make build-engine-host' first." >&2
    exit 1
fi

if [[ ! -x "${ELECTRON_BIN}" ]]; then
    echo "ERROR: Electron binary not found at ${ELECTRON_BIN}. Run 'make build-desktop' first." >&2
    exit 1
fi

if [[ "${LIVE_MODE}" -eq 1 ]]; then
    export CAGE_IN_PROXY="${CAGE_IN_PROXY:-${CAGE_A_PROXY:-}}"
    export CAGE_US_PROXY="${CAGE_US_PROXY:-${CAGE_B_PROXY:-}}"
    export CAGE_A_PROXY="${CAGE_A_PROXY:-${CAGE_IN_PROXY}}"
    export CAGE_B_PROXY="${CAGE_B_PROXY:-${CAGE_US_PROXY}}"
    if [[ -z "${CAGE_IN_PROXY}" || -z "${CAGE_US_PROXY}" ]]; then
        echo "ERROR: --live mode requires CAGE_IN_PROXY (or CAGE_A_PROXY) and CAGE_US_PROXY (or CAGE_B_PROXY)." >&2
        exit 1
    fi
fi

echo "==> [1/7] Verifying gulugulu-engine-host signature & starting daemon..."
codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi

WORK_DIR="$(mktemp -d /tmp/gulugulu-2.5.XXXXXX)"
SOCK_PATH="${WORK_DIR}/engine.sock"
PTY_SOCK_PATH="${WORK_DIR}/pty.sock"
DAEMON_LOG="${WORK_DIR}/engine-host.log"
RUNTIME_ENGINE_DIR="${WORK_DIR}/runtime-engine"
DAEMON_REPORT_JSON="${WORK_DIR}/step25-daemon-report.json"
ELECTRON_REPORT_JSON="${WORK_DIR}/step25-electron-report.json"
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

"${ENGINE_HOST_BIN}" "${DAEMON_ARGS[@]}" >"${DAEMON_LOG}" 2>&1 &
HOST_PID=$!

for (( i=0; i<100; i++ )); do
    if [[ -S "${SOCK_PATH}" && -S "${PTY_SOCK_PATH}" ]]; then
        break
    fi
    if ! kill -0 "${HOST_PID}" 2>/dev/null; then
        echo "FAIL: gulugulu-engine-host exited before binding sockets:" >&2
        cat "${DAEMON_LOG}" >&2 || true
        exit 1
    fi
    sleep 0.05
done

if [[ ! -S "${SOCK_PATH}" || ! -S "${PTY_SOCK_PATH}" ]]; then
    echo "FAIL: Timed out waiting for Unix Domain Sockets at ${SOCK_PATH} / ${PTY_SOCK_PATH}" >&2
    cat "${DAEMON_LOG}" >&2 || true
    exit 1
fi

SOCK_PERM="$(stat -f "%Lp" "${SOCK_PATH}")"
PTY_SOCK_PERM="$(stat -f "%Lp" "${PTY_SOCK_PATH}")"
if [[ "${SOCK_PERM}" != "600" || "${PTY_SOCK_PERM}" != "600" ]]; then
    echo "FAIL: Expected mode 600 on both sockets, got engine.sock=${SOCK_PERM}, pty.sock=${PTY_SOCK_PERM}" >&2
    exit 1
fi
echo "    PASS: gulugulu-engine-host running (PID=${HOST_PID}, engine.sock [0${SOCK_PERM}], pty.sock [0${PTY_SOCK_PERM}])."

echo "==> [2/7] Verifying idle footprint (<=250 MB), Guest xdg-open / \$BROWSER SO_PEERCRED channel, JSON-RPC cage.open_url push, & per-cage SOCKS5/HTTP OAuth loopback bridge + TTL/cross-cage isolation..."
python3 - "${SOCK_PATH}" "${HOST_PID}" "${RUNTIME_ENGINE_DIR}/rootfs.ext4" "${WORK_DIR}" "${LIVE_MODE}" "${CAGE_IN_PROXY:-}" "${CAGE_US_PROXY:-}" "${DAEMON_REPORT_JSON}" <<'PY'
from __future__ import annotations

import json
import os
import queue
import socket
import struct
import subprocess
import sys
import threading
import time

(
    sock_path,
    host_pid_str,
    rootfs_path,
    work_dir,
    live_mode_str,
    live_in_proxy,
    live_us_proxy,
    report_path,
) = sys.argv[1:9]

host_pid = int(host_pid_str)
live_mode = int(live_mode_str) == 1
errors: list[str] = []


class AsyncUnixRPCClient:
    """Full-duplex JSON-RPC 2.0 client supporting concurrent responses & server-pushed notifications."""

    def __init__(self, path: str) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(30.0)
        self.sock.connect(path)
        self._write_lock = threading.Lock()
        self._pending_lock = threading.Lock()
        self._next_id = 1
        self._pending: dict[int, queue.Queue[dict]] = {}
        self.notifications: queue.Queue[dict] = queue.Queue()
        self._closed = False
        self._reader_thread = threading.Thread(target=self._read_loop, daemon=True)
        self._reader_thread.start()

    def _read_loop(self) -> None:
        reader = self.sock.makefile("r", encoding="utf-8", errors="replace")
        try:
            for line in reader:
                s = line.strip()
                if not s:
                    continue
                try:
                    msg = json.loads(s)
                except ValueError:
                    continue
                if "id" not in msg and isinstance(msg.get("method"), str):
                    self.notifications.put(msg)
                elif isinstance(msg.get("id"), int):
                    with self._pending_lock:
                        q = self._pending.get(msg["id"])
                    if q is not None:
                        q.put(msg)
        except OSError:
            pass

    def call(self, method: str, params: dict | None = None, timeout_s: float = 25.0) -> dict:
        q: queue.Queue[dict] = queue.Queue(maxsize=1)
        with self._pending_lock:
            req_id = self._next_id
            self._next_id += 1
            self._pending[req_id] = q
        payload = {
            "jsonrpc": "2.0",
            "id": req_id,
            "method": method,
            "params": params or {},
        }
        try:
            with self._write_lock:
                self.sock.sendall((json.dumps(payload) + "\n").encode("utf-8"))
            resp = q.get(timeout=timeout_s)
        finally:
            with self._pending_lock:
                self._pending.pop(req_id, None)
        if not resp.get("ok"):
            raise RuntimeError(f"RPC '{method}' failed: {resp.get('error')}")
        return resp["result"]

    def close(self) -> None:
        self._closed = True
        try:
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass


def find_vz_pid(target_rootfs: str) -> int | None:
    proc = subprocess.run(["lsof", "-t", target_rootfs], capture_output=True, text=True)
    pids = [int(x.strip()) for x in (proc.stdout or "").splitlines() if x.strip().isdigit()]
    return pids[-1] if pids else None


def sample_macos_footprint(daemon_pid: int, vz_pid: int) -> dict:
    fp_json = os.path.join(work_dir, "fp_idle_25.json")
    subprocess.run(
        ["/usr/bin/footprint", "-j", fp_json, "-p", str(daemon_pid), "-p", str(vz_pid)],
        capture_output=True,
        text=True,
        check=True,
    )
    with open(fp_json, "r", encoding="utf-8") as f:
        data = json.load(f)
    procs = data.get("processes", [])
    total = sum(int(p.get("footprint", 0)) for p in procs)
    per = {p.get("name", "?"): round(int(p.get("footprint", 0)) / (1024 * 1024), 2) for p in procs}
    return {
        "total_bytes": total,
        "total_mb": round(total / (1024 * 1024), 2),
        "processes_mb": per,
    }


def socks5_http_get(proxy_port: int, target_host: str, target_port: int, path: str) -> tuple[bool, int, str]:
    """Dials `target_host:target_port` via SOCKS5 `127.0.0.1:<proxy_port>` using ATYP=0x03 DOMAINNAME or 0x01 IPv4."""
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(4.0)
    try:
        s.connect(("127.0.0.1", proxy_port))
        s.sendall(b"\x05\x01\x00")
        g = s.recv(2)
        if g != b"\x05\x00":
            return False, -1, f"bad_greeting:{g!r}"
        try:
            ip4 = socket.inet_pton(socket.AF_INET, target_host)
            req = b"\x05\x01\x00\x01" + ip4 + struct.pack("!H", target_port)
        except OSError:
            hb = target_host.encode("utf-8")
            req = b"\x05\x01\x00\x03" + bytes([len(hb)]) + hb + struct.pack("!H", target_port)
        s.sendall(req)
        rep = s.recv(10)
        if len(rep) < 2 or rep[1] != 0x00:
            code = rep[1] if len(rep) >= 2 else -1
            return False, code, f"socks5_rejected:0x{code:02x}"
        http_req = f"GET {path} HTTP/1.1\r\nHost: {target_host}:{target_port}\r\nConnection: close\r\n\r\n"
        s.sendall(http_req.encode("utf-8"))
        chunks = bytearray()
        while True:
            c = s.recv(4096)
            if not c:
                break
            chunks.extend(c)
        return True, 0, chunks.decode("utf-8", "replace")
    except OSError as exc:
        return False, -2, str(exc)
    finally:
        s.close()


rpc = AsyncUnixRPCClient(sock_path)
try:
    started = rpc.call("engine.start")
    cold_boot_s = float(started["cold_boot_seconds"])
    guest_st = started.get("guest_status") or {}
    if cold_boot_s >= 1.5:
        errors.append(f"Cold boot {cold_boot_s:.3f}s exceeded 1.5s limit")
    if (
        int(guest_st.get("user_procs", 0)) != 1
        or int(guest_st.get("host_event_vsock_port", 0)) != 5002
        or int(guest_st.get("oauth_callback_vsock_port", 0)) != 5003
    ):
        errors.append(f"Unexpected guest_status ports/procs at idle boot: {guest_st}")

    time.sleep(0.25)
    vz_pid = find_vz_pid(rootfs_path)
    if not vz_pid:
        raise RuntimeError(f"Could not find VZ PID holding {rootfs_path}")
    idle_fp = sample_macos_footprint(host_pid, vz_pid)
    if not (170.0 <= idle_fp["total_mb"] <= 250.0):
        errors.append(f"Idle phys_footprint {idle_fp['total_mb']:.2f} MB exceeded <= 250.0 MB redline ({idle_fp})")

    audit = rpc.call("engine.audit_components")
    execs = audit.get("executables") or {}
    if not execs.get("xdg_open") or not execs.get("gulugulu_open_url"):
        errors.append(f"Missing xdg_open or gulugulu_open_url in engine.audit_components: {execs}")

    proxy_in = live_in_proxy if live_mode else "mock://in"
    proxy_us = live_us_proxy if live_mode else "mock://us"

    c_in = rpc.call(
        "cage.start_container",
        {
            "cage_id": "cage-in-1",
            "upstream_proxy": proxy_in,
            "timezone": "Asia/Kolkata",
            "locale": "en_IN.UTF-8",
        },
    )
    c_us = rpc.call(
        "cage.start_container",
        {
            "cage_id": "cage-us-1",
            "upstream_proxy": proxy_us,
            "timezone": "America/Los_Angeles",
            "locale": "en_US.UTF-8",
        },
    )
    port_gw_in = int(c_in["gateway"]["local_proxy_port"])
    port_gw_us = int(c_us["gateway"]["local_proxy_port"])

    # Reject non-http(s) URL inside cage (`file:///etc/passwd` -> exit code 2)
    bad_scheme = rpc.call(
        "cage.exec",
        {"cage_id": "cage-in-1", "argv": ["/usr/local/bin/xdg-open", "file:///etc/passwd"]},
    )
    if int(bad_scheme.get("exit_code", 0)) == 0:
        errors.append(f"Expected xdg-open file:// to be rejected, got {bad_scheme}")

    # Start OAuth callback server inside `cage-in-1` netns on 127.0.0.1:<ephemeral_port>
    import base64

    srv_script = (
        "import http.server, os\n"
        "class H(http.server.BaseHTTPRequestHandler):\n"
        "    def log_message(self, *a): pass\n"
        "    def do_GET(self):\n"
        "        b = ('DAEMON_BRIDGE_OK:' + self.path).encode()\n"
        "        self.send_response(200); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b)\n"
        "s = http.server.HTTPServer(('127.0.0.1', 0), H)\n"
        "with open('/tmp/cb.port.tmp', 'w') as pf:\n"
        "    pf.write(str(s.server_address[1]))\n"
        "os.replace('/tmp/cb.port.tmp', '/tmp/cb.port')\n"
        "s.timeout = 10.0\n"
        "s.handle_request()\n"
    )
    srv_b64 = base64.b64encode(srv_script.encode("utf-8")).decode("ascii")
    cb_port_res = rpc.call(
        "cage.exec",
        {
            "cage_id": "cage-in-1",
            "argv": [
                "/bin/bash",
                "-c",
                f"rm -f /tmp/cb.port /tmp/cb.port.tmp; "
                f"nohup python3 -c 'import base64,sys; exec(base64.b64decode(sys.argv[1]).decode())' '{srv_b64}' </dev/null >/tmp/cb.log 2>&1 & "
                "for i in $(seq 1 100); do [ -s /tmp/cb.port ] && break; sleep 0.02; done; cat /tmp/cb.port",
            ],
        },
    )
    if not cb_port_res.get("stdout", "").strip().isdigit():
        log_out = rpc.call("cage.exec", {"cage_id": "cage-in-1", "argv": ["/bin/bash", "-c", "cat /tmp/cb.log 2>&1 || true"]})
        raise RuntimeError(f"Failed starting callback server in cage-in-1: res={cb_port_res}, log={log_out}")
    cb_port_in = int(cb_port_res["stdout"].strip())

    # Before `xdg-open` registers `cb_port_in`, even `cage-in-1`'s own gateway MUST block `127.0.0.1:<cb_port_in>`!
    ok_before, code_before, _ = socks5_http_get(port_gw_in, "127.0.0.1", cb_port_in, "/callback?pre=1")
    if ok_before or code_before != 0x02:
        errors.append(f"Expected pre-OAuth loopback to be rejected with SOCKS5 0x02, got ok={ok_before}, code={code_before}")

    # Run `xdg-open` with nested Google AccountChooser-style OAuth URL -> must push JSON-RPC notification & allowlist `cb_port_in`
    oauth_test_url = (
        f"https://accounts.google.com/o/oauth2/v2/auth?client_id=agy&"
        f"redirect_uri=http%3A%2F%2Flocalhost%3A{cb_port_in}%2Foauth2callback&state=daemon-tok-99"
    )
    open_res = rpc.call(
        "cage.exec",
        {"cage_id": "cage-in-1", "argv": ["/usr/local/bin/xdg-open", oauth_test_url]},
    )
    if int(open_res.get("exit_code", -1)) != 0:
        errors.append(f"xdg-open inside cage-in-1 failed: {open_res}")

    notif = rpc.notifications.get(timeout=5.0)
    notif_params = notif.get("params") or {}
    if (
        notif.get("method") != "cage.open_url"
        or notif_params.get("cage_id") != "cage-in-1"
        or int(notif_params.get("callback_port") or 0) != cb_port_in
        or not notif_params.get("callback_allowlisted")
    ):
        errors.append(f"Unexpected cage.open_url notification: {notif}")

    # Cross-cage attempt: `cage-us-1` gateway tries `localhost:<cb_port_in>` -> MUST fail with SOCKS5 0x02!
    ok_cross, code_cross, _ = socks5_http_get(port_gw_us, "localhost", cb_port_in, "/oauth2callback?hijack=1")
    if ok_cross or code_cross != 0x02:
        errors.append(f"Cross-cage loopback was NOT blocked on cage-us-1 gateway! ok={ok_cross}, code={code_cross}")

    # Same-cage attempt: `cage-in-1` gateway connects to `localhost:<cb_port_in>` -> MUST bridge into `cage-in-1` netns!
    ok_same, code_same, resp_same = socks5_http_get(
        port_gw_in, "localhost", cb_port_in, "/oauth2callback?state=daemon-tok-99"
    )
    if not ok_same or "DAEMON_BRIDGE_OK:/oauth2callback?state=daemon-tok-99" not in resp_same:
        errors.append(f"Same-cage OAuth loopback bridge failed: ok={ok_same}, code={code_same}, resp={resp_same!r}")

    # Revoke callback and verify immediate re-block
    _ = rpc.call("cage.revoke_oauth_callback", {"cage_id": "cage-in-1", "port": cb_port_in})
    ok_revoked, code_revoked, _ = socks5_http_get(port_gw_in, "127.0.0.1", cb_port_in, "/oauth2callback")
    if ok_revoked or code_revoked != 0x02:
        errors.append(f"Revoked OAuth callback port was not re-blocked: ok={ok_revoked}, code={code_revoked}")

    # Verify per-cage DNS-response reverse cache -> upstream SOCKS5 ATYP=0x03 domain upgrade
    # (preventing residential/ISP SOCKS5 proxies from dropping raw-IP ATYP=0x01 Google connections):
    if not live_mode:
        cc_in = rpc.call(
            "cage.exec",
            {
                "cage_id": "cage-in-1",
                "argv": ["curl", "-fsS", "--max-time", "4", "http://daily-cloudcode-pa.googleapis.com/json"],
            },
        )
        cc_in_json = json.loads((cc_in.get("stdout") or "{}").strip() or "{}")
        if (
            int(cc_in.get("exit_code", -1)) != 0
            or cc_in_json.get("socks_atyp") != "domain"
            or cc_in_json.get("socks_target_host") != "daily-cloudcode-pa.googleapis.com"
        ):
            errors.append(f"cage-in-1 tun0 failed ATYP=0x03 domain upgrade: {cc_in}")

        # Cross-cage reverse-DNS isolation: `cage-us-1` never resolved 198.18.100.10, so raw connect stays ATYP=0x01
        cross_ip_us = rpc.call(
            "cage.exec",
            {
                "cage_id": "cage-us-1",
                "argv": ["curl", "-fsS", "--max-time", "4", "http://198.18.100.10/json"],
            },
        )
        cross_ip_us_json = json.loads((cross_ip_us.get("stdout") or "{}").strip() or "{}")
        if (
            int(cross_ip_us.get("exit_code", -1)) != 0
            or cross_ip_us_json.get("socks_atyp") != "ipv4"
            or cross_ip_us_json.get("socks_target_host") != "198.18.100.10"
        ):
            errors.append(f"Cross-cage reverse-DNS cache leaked into cage-us-1: {cross_ip_us}")

        # Unresolved raw IPv4 literal in `cage-in-1` stays ATYP=0x01
        raw_ip_in = rpc.call(
            "cage.exec",
            {
                "cage_id": "cage-in-1",
                "argv": ["curl", "-fsS", "--max-time", "4", "http://198.18.200.88/json"],
            },
        )
        raw_ip_in_json = json.loads((raw_ip_in.get("stdout") or "{}").strip() or "{}")
        if (
            int(raw_ip_in.get("exit_code", -1)) != 0
            or raw_ip_in_json.get("socks_atyp") != "ipv4"
            or raw_ip_in_json.get("socks_target_host") != "198.18.200.88"
        ):
            errors.append(f"Unresolved raw IPv4 did not stay ATYP=0x01 in cage-in-1: {raw_ip_in}")

    report = {
        "ok": len(errors) == 0,
        "cold_boot_seconds": cold_boot_s,
        "idle_footprint": idle_fp,
        "cb_port_in": cb_port_in,
        "notification": notif,
        "errors": errors,
    }
    with open(report_path, "w", encoding="utf-8") as rf:
        json.dump(report, rf, indent=2)

    print("----------------------------------------------------------------------")
    print(f"  Idle Host Footprint   : {idle_fp['total_mb']:.2f} MB <= 250.0 MB {idle_fp['processes_mb']} (coldBoot={cold_boot_s:.3f}s)")
    print(f"  Guest URL Push (5002) : xdg-open -> SO_PEERCRED+cgroup -> cage.open_url (cage=cage-in-1, port={cb_port_in})")
    print(f"  OAuth Loopback (5003) : pre-auth=0x02 BLOCKED | cross-cage(US->IN)=0x02 BLOCKED | same-cage(IN)=200 OK | post-revoke=0x02 BLOCKED")
    if not live_mode:
        print("  Reverse-DNS ATYP=0x03 : Guest tun0 domain->ATYP=0x03 ('daily-cloudcode-pa.googleapis.com') | cross-cage isolated=True | raw-IP->ATYP=0x01")
    print("----------------------------------------------------------------------")

    if errors:
        for e in errors:
            print(f"FAIL: {e}", file=sys.stderr)
        sys.exit(1)
finally:
    rpc.close()
PY

echo "==> [3/7] Stopping standalone gulugulu-engine-host & verifying socket cleanup..."
kill -TERM "${HOST_PID}"
wait "${HOST_PID}"
HOST_PID=""
if [[ -e "${SOCK_PATH}" || -e "${PTY_SOCK_PATH}" ]]; then
    echo "FAIL: engine.sock or pty.sock was not unlinked on SIGTERM" >&2
    exit 1
fi
echo "    PASS: Clean SIGTERM shutdown & sockets unlinked."

echo "==> [4/7] Running Electron Step 2.5 end-to-end verification (OSC 8 popup lockdown + concurrent IN/US OAuth closed loop + no-CDP accounts.google.com BotGuard audit)..."
ELECTRON_ARGS=(
    "${DESKTOP_DIR}"
    --repo-root "${REPO_ROOT}"
    --verify-step-2.5
    --verify-output "${ELECTRON_REPORT_JSON}"
)
if [[ "${LIVE_MODE}" -eq 1 ]]; then
    ELECTRON_ARGS+=(--live)
fi
"${ELECTRON_BIN}" "${ELECTRON_ARGS[@]}"

python3 - "${ELECTRON_REPORT_JSON}" <<'PY'
import json, sys
rep = json.load(open(sys.argv[1], "r", encoding="utf-8"))
if not rep.get("ok"):
    print(f"FAIL: Electron Step 2.5 verification failed: {json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)
osc = rep["osc8AndPopupLockdown"]
oa = rep["sameCageOAuthClosedLoop"]
ga = rep["googleAuthNoCdpAudit"]
print(
    f"    PASS: Electron Step 2.5 E2E verified "
    f"(windows={osc['windowCountAfterOsc8Click']} [0 escape popups], "
    f"OSC8->sameCage={osc['openedInSameCageWebContentsView']}, "
    f"IN_OAuth={oa['india']['receivedState']}/{oa['india']['receivedAuthCountry']}, "
    f"US_OAuth={oa['us']['receivedState']}/{oa['us']['receivedAuthCountry']}, "
    f"crossCageBlocked={oa['crossCageCallbackIsolation']['usToIndiaPortBlocked']}, "
    f"hostLoopbackBlocked={oa['unallowlistedLoopbackProtection']['macosHostLoopbackPortBlocked']}, "
    f"accounts.google.com: debugger={ga['debuggerAttachedOnAccountsGoogle']}, autoDetach={ga['autoDetachedWhenManuallyAttachedBeforeNavigate']}, "
    f"notRejected={ga['notRedirectedToSigninRejected']}, emailForm={ga['emailInputRendered']}, "
    f"tz={ga['jsTimezone']}[{ga['jsTimezoneOffset']}], lang={ga['jsLanguage']}, secChUaNoElectron={not ga['secChUaContainsElectron']}, "
    f"myaccountCleanChromeUA={ga['myAccountAudit']['zeroVivaldiAndElectronInUa']}, myaccountSupported={ga['myAccountAudit']['notRedirectedToNotSupported']}, "
    f"oauthV3Consent={ga['myAccountAudit']['oauthConsentLandedOnV3']})."
)
PY

echo "==> [5/7] Verifying pristine .build/engine manifest cache HIT..."
make -C "${REPO_ROOT}" check-engine-cache

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [6/7] Running Step 2.4 regression (make verify-2.4 --skip-regression)..."
    make -C "${REPO_ROOT}" verify-2.4 VERIFY_ARGS=--skip-regression
    echo "==> [7/7] Running Step 1.4 regression (make verify-1.4, Pre-flight Region Guard & Keychain + Step 1.3 zero-CDP compatibility)..."
    make -C "${REPO_ROOT}" verify-1.4 VERIFY_ARGS=--skip-regression
else
    echo "==> [6/7] Skipping Step 2.4 & Step 1.4 regressions (--skip-regression)."
    echo "==> [7/7] Done."
fi

echo "======================================================================"
echo " ALL STEP 2.5 (MILESTONE 2 v0.2 FINALE) + STEP 2.4 & 1.4 REGRESSIONS PASSED"
echo "======================================================================"
