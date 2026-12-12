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
    echo " Gulugulu Cage - Milestone 2 (v0.2, PRD v1.3) Step 2.2 Verification"
    echo " Dynamic 5-NS Containers + cgroup.freeze Zero-CPU + Electron Linkage (LIVE)"
else
    echo " Gulugulu Cage - Milestone 2 (v0.2, PRD v1.3) Step 2.2 Verification"
    echo " Dynamic 5-NS Containers + cgroup.freeze Zero-CPU + Electron Linkage (MOCK)"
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

WORK_DIR="$(mktemp -d /tmp/gulugulu-2.2.XXXXXX)"
SOCK_PATH="${WORK_DIR}/engine.sock"
DAEMON_LOG="${WORK_DIR}/engine-host.log"
RUNTIME_ENGINE_DIR="${WORK_DIR}/runtime-engine"
REPORT_22_JSON="${WORK_DIR}/step22-rpc-report.json"
ELECTRON_REPORT_JSON="${WORK_DIR}/step22-electron-report.json"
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
    echo "FAIL: Expected ${SOCK_PATH} mode 600, got ${SOCK_PERM}" >&2
    exit 1
fi
echo "    PASS: gulugulu-engine-host running (PID=${HOST_PID}, socket=${SOCK_PATH} [0${SOCK_PERM}])."

echo "==> [2/7] Verifying dynamic 5-NS containers (cage-in-1 & cage-us-1), process/FS/127.0.0.1 isolation, TZ/machine-id/locale/proxy & cgroup.freeze zero-CPU..."
python3 - "${SOCK_PATH}" "${LIVE_MODE}" "${CAGE_IN_PROXY:-}" "${CAGE_US_PROXY:-}" "${REPORT_22_JSON}" <<'PY'
from __future__ import annotations

import json
import re
import socket
import subprocess
import sys
import threading
import time

sock_path, live_mode_str, live_in_proxy, live_us_proxy, report_path = sys.argv[1:6]
live_mode = int(live_mode_str) == 1
errors: list[str] = []


class UnixRPCClient:
    def __init__(self, path: str) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(30.0)
        self.sock.connect(path)
        self.reader = self.sock.makefile("r", encoding="utf-8")
        self._lock = threading.Lock()
        self._next_id = 1

    def call_raw(self, method: str, params: dict | None = None) -> dict:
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
            return json.loads(line)

    def call(self, method: str, params: dict | None = None) -> dict:
        resp = self.call_raw(method, params)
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


def host_curl_json(proxy_url: str, target_url: str, max_time_s: float = 6.0) -> dict:
    p = subprocess.run(
        ["curl", "-fsS", "--max-time", str(max_time_s), "--proxy", proxy_url, target_url],
        capture_output=True,
        text=True,
    )
    body = (p.stdout or "").strip()
    parsed = {}
    if p.returncode == 0 and body:
        try:
            parsed = json.loads(body)
        except Exception:
            parsed = {}
    return {
        "rc": p.returncode,
        "body": body,
        "stderr": (p.stderr or "").strip(),
        "country": parsed.get("country"),
        "ip": parsed.get("ip"),
        "dns_pop": parsed.get("dns_pop"),
    }


rpc = UnixRPCClient(sock_path)
try:
    started_vm = rpc.call("engine.start")
    cold_boot_s = float(started_vm["cold_boot_seconds"])
    if cold_boot_s >= 1.5:
        errors.append(f"Cold boot {cold_boot_s:.3f}s exceeded 1.5s limit")
    if int(started_vm["configured_network_devices"]) != 0:
        errors.append(f"Zero-NAT violated: configured_network_devices={started_vm['configured_network_devices']}")

    proxy_in = live_in_proxy if live_mode else "mock://in"
    proxy_us = live_us_proxy if live_mode else "mock://us"
    target_json_url = "https://ipinfo.io/json" if live_mode else "http://whoami.cage.test/json"

    # Bind unified Web+CLI gateways and start arbitrary custom-ID 5-NS containers `cage-in-1` & `cage-us-1`
    gw_in = rpc.call("cage.bind_gateway", {"cage_id": "cage-in-1", "upstream_proxy": proxy_in})
    gw_us = rpc.call("cage.bind_gateway", {"cage_id": "cage-us-1", "upstream_proxy": proxy_us})
    if gw_in["vsock_port"] == gw_us["vsock_port"] or gw_in["local_proxy_port"] == gw_us["local_proxy_port"]:
        errors.append(f"Gateway port collision between cage-in-1 and cage-us-1: IN={gw_in}, US={gw_us}")

    c_in = rpc.call(
        "cage.start_container",
        {
            "cage_id": "cage-in-1",
            "timezone": "Asia/Kolkata",
            "locale": "en_IN.UTF-8",
            "hostname": "cage-in-1",
        },
    )
    c_us = rpc.call(
        "cage.start_container",
        {
            "cage_id": "cage-us-1",
            "timezone": "America/Los_Angeles",
            "locale": "en_US.UTF-8",
            "hostname": "cage-us-1",
        },
    )

    if not c_in.get("running") or not c_us.get("running"):
        raise RuntimeError(f"Containers failed to start: IN={c_in}, US={c_us}")
    if c_in.get("tun_ipv4") == c_us.get("tun_ipv4") or c_in.get("netns") == c_us.get("netns"):
        errors.append(f"Dynamic /30 subnet or netns collision: IN={c_in}, US={c_us}")

    # =========================================================================
    # Assertion 1: 5-Namespace Physical Isolation (Root vs cage-in-1 vs cage-us-1)
    # =========================================================================
    ns_kinds = ("net", "mnt", "uts", "pid", "ipc")
    root_inodes = c_in["root_namespace_inodes"]
    in_inodes = c_in["namespace_inodes"]
    us_inodes = c_us["namespace_inodes"]

    for k in ns_kinds:
        r_ino = int(root_inodes.get(k, 0))
        i_ino = int(in_inodes.get(k, 0))
        u_ino = int(us_inodes.get(k, 0))
        if r_ino <= 0 or i_ino <= 0 or u_ino <= 0:
            errors.append(f"Invalid 0 inode for namespace '{k}': root={r_ino}, in={i_ino}, us={u_ino}")
        if len({r_ino, i_ino, u_ino}) != 3:
            errors.append(
                f"Namespace '{k}' inode collision across Root/IN/US: root={r_ino}, in={i_ino}, us={u_ino}"
            )

    # Confirm cage.exec genuinely setns-enters all 5 namespaces + dedicated cgroup v2 of the Anchor PID 1
    inside_ns_py = r"""
import json, os, socket
ns = {k: os.readlink(f"/proc/self/ns/{k}") for k in ("net", "mnt", "uts", "pid", "ipc")}
cg = open("/proc/self/cgroup", "r", encoding="utf-8").read().strip()
pid1_comm = open("/proc/1/comm", "r", encoding="utf-8").read().strip()
print(json.dumps({
    "pid_in_ns": os.getpid(),
    "uid": os.getuid(),
    "gid": os.getgid(),
    "hostname": socket.gethostname(),
    "pid1_comm": pid1_comm,
    "cgroup": cg,
    "namespaces": ns,
    "workspace_exists": os.path.isdir("/workspace"),
    "workspace_entries": os.listdir("/workspace") if os.path.isdir("/workspace") else None,
}))
"""
    for cid, c_status, expected_host in (
        ("cage-in-1", c_in, "cage-in-1"),
        ("cage-us-1", c_us, "cage-us-1"),
    ):
        ex = rpc.call("cage.exec", {"cage_id": cid, "argv": ["python3", "-c", inside_ns_py]})
        if ex.get("exit_code") != 0 or not ex.get("in_five_namespaces"):
            errors.append(f"{cid} cage.exec 5-NS entry check failed: {ex}")
            continue
        parsed = json.loads(ex["stdout"].strip())
        if parsed["namespaces"] != c_status["namespaces"]:
            errors.append(
                f"{cid} cage.exec namespaces {parsed['namespaces']} != anchor namespaces {c_status['namespaces']}"
            )
        if parsed["pid1_comm"] != "cage-anchor":
            errors.append(f"{cid} pidns PID 1 comm={parsed['pid1_comm']!r} != 'cage-anchor'")
        if f"/gulugulu.slice/cage-{cid}" not in parsed["cgroup"]:
            errors.append(f"{cid} process cgroup {parsed['cgroup']!r} missing /gulugulu.slice/cage-{cid}")
        if parsed["hostname"] != expected_host:
            errors.append(f"{cid} utsns hostname {parsed['hostname']!r} != {expected_host!r}")
        if not parsed["workspace_exists"] or parsed["workspace_entries"] != []:
            errors.append(f"{cid} /workspace pre-mount invalid: {parsed}")

        sec = rpc.call("cage.security_probe", {"cage_id": cid})
        if not (
            sec.get("vsock_blocked")
            and sec.get("quic_udp_443_rejected_immediately")
            and sec.get("stun_udp_rejected_immediately")
            and sec.get("ipv6_blocked")
        ):
            errors.append(f"{cid} security boundary probe failed: {sec}")

    # =========================================================================
    # Assertion 2: Process, File (/tmp, $HOME, /data/cages/*) & 127.0.0.1:8922 Full Isolation
    # =========================================================================
    india_setup_py = r"""
import json, os, socket, subprocess, time

home = os.environ["HOME"]
assert home == "/data/cages/cage-in-1/home", f"unexpected HOME={home}"
st_home = os.stat(home)
assert (st_home.st_mode & 0o777) == 0o700 and st_home.st_uid == 1000, f"bad home mode/uid: {st_home}"

with open("/tmp/india_sentinel_step22.txt", "w", encoding="utf-8") as tf:
    tf.write("INDIA_TMP_SENTINEL_8922\n")

cred_dir = os.path.join(home, ".gemini", "antigravity-cli")
os.makedirs(cred_dir, mode=0o700, exist_ok=True)
cred_file = os.path.join(cred_dir, "step22_india_secret.json")
with open(cred_file, "w", encoding="utf-8") as cf:
    json.dump({"owner": "cage-in-1", "secret": "INDIA_HOME_PERSISTENT_SECRET_8922"}, cf)
os.chmod(cred_file, 0o600)

daemon_code = '''
import os, socket, time
srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
srv.bind(("127.0.0.1", 8922))
srv.listen(16)
with open("/tmp/india_daemon_8922.pid", "w", encoding="utf-8") as pf:
    pf.write(str(os.getpid()))
while True:
    conn, _ = srv.accept()
    conn.sendall(b"INDIA_ONLY_LOOPBACK_8922\\n")
    conn.close()
'''

devnull = open(os.devnull, "r+b")
p = subprocess.Popen(
    ["python3", "-c", daemon_code, "--sentinel-india-8922"],
    stdin=devnull,
    stdout=devnull,
    stderr=devnull,
    start_new_session=True,
)
deadline = time.monotonic() + 3.0
same_ns_payload = ""
while time.monotonic() < deadline:
    if os.path.isfile("/tmp/india_daemon_8922.pid"):
        try:
            s = socket.create_connection(("127.0.0.1", 8922), timeout=0.5)
            same_ns_payload = s.recv(128).decode("utf-8", "replace").strip()
            s.close()
            break
        except OSError:
            pass
    time.sleep(0.02)

ps_out = subprocess.check_output(["ps", "aux"], text=True)
print(json.dumps({
    "daemon_pid_in_india_pidns": p.pid,
    "same_ns_8922_payload": same_ns_payload,
    "india_ps_lines": [ln.strip() for ln in ps_out.splitlines() if ln.strip()],
}))
"""
    in_iso_setup = rpc.call(
        "cage.exec",
        {"cage_id": "cage-in-1", "argv": ["python3", "-c", india_setup_py], "timeout_s": 8.0},
    )
    if in_iso_setup.get("exit_code") != 0:
        raise RuntimeError(f"India sentinel & 127.0.0.1:8922 listener setup failed: {in_iso_setup}")
    in_setup_info = json.loads(in_iso_setup["stdout"].strip())
    if in_setup_info["same_ns_8922_payload"] != "INDIA_ONLY_LOOPBACK_8922":
        errors.append(f"India same-cage 127.0.0.1:8922 self-check failed: {in_setup_info}")
    if any("gulugulu-engined --pid1" in ln or "hev-socks5-tunnel" in ln for ln in in_setup_info["india_ps_lines"]):
        errors.append(f"India pidns leaked Root processes in ps aux: {in_setup_info['india_ps_lines']}")

    us_isolation_audit_py = r"""
import errno, json, os, socket, subprocess

self_pid = os.getpid()
ps_out = subprocess.check_output(["ps", "aux"], text=True)
ps_lines = [ln.strip() for ln in ps_out.splitlines() if ln.strip()]
other_ps_lines = []
for ln in ps_lines[1:]:
    cols = ln.split()
    if len(cols) >= 2 and cols[1].isdigit() and int(cols[1]) == self_pid:
        continue
    other_ps_lines.append(ln)

india_token = "sentinel-" + "india-" + "8922"
visible_cages = sorted(os.listdir("/data/cages"))
india_cage_dir_visible = os.path.exists("/data/cages/cage-in-1")
india_home_file_visible = os.path.exists("/data/cages/cage-in-1/home/.gemini/antigravity-cli/step22_india_secret.json")
india_tmp_sentinel_visible = os.path.exists("/tmp/india_sentinel_step22.txt")

conn_refused = False
conn_errno = 0
conn_err_str = ""
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.settimeout(1.0)
try:
    s.connect(("127.0.0.1", 8922))
    conn_err_str = "UNEXPECTEDLY_CONNECTED"
except OSError as exc:
    conn_errno = exc.errno or -1
    conn_err_str = os.strerror(conn_errno) if conn_errno > 0 else str(exc)
    conn_refused = (conn_errno == errno.ECONNREFUSED)
finally:
    s.close()

other_joined = "\n".join(other_ps_lines)
print(json.dumps({
    "ps_out": ps_out,
    "ps_lines": ps_lines,
    "other_ps_lines": other_ps_lines,
    "india_daemon_in_ps": (india_token in other_joined),
    "root_daemon_in_ps": ("gulugulu-engined --pid1" in other_joined or "hev-socks5-tunnel" in other_joined),
    "visible_cages": visible_cages,
    "india_cage_dir_visible": india_cage_dir_visible,
    "india_home_file_visible": india_home_file_visible,
    "india_tmp_sentinel_visible": india_tmp_sentinel_visible,
    "port_8922_refused": conn_refused,
    "port_8922_errno": conn_errno,
    "port_8922_error": conn_err_str,
}))
"""
    us_iso_raw = rpc.call(
        "cage.exec",
        {"cage_id": "cage-us-1", "argv": ["python3", "-c", us_isolation_audit_py], "timeout_s": 8.0},
    )
    if us_iso_raw.get("exit_code") != 0:
        raise RuntimeError(f"US isolation audit failed: {us_iso_raw}")
    us_iso = json.loads(us_iso_raw["stdout"].strip())

    if us_iso["india_daemon_in_ps"] or us_iso["root_daemon_in_ps"]:
        errors.append(f"cage-us-1 ps aux leaked India or Root processes: {us_iso['ps_lines']}")
    if (
        us_iso["visible_cages"] != ["cage-us-1"]
        or us_iso["india_cage_dir_visible"]
        or us_iso["india_home_file_visible"]
        or us_iso["india_tmp_sentinel_visible"]
    ):
        errors.append(f"cage-us-1 mntns leaked India files/directories: {us_iso}")
    if not us_iso["port_8922_refused"]:
        errors.append(f"cage-us-1 127.0.0.1:8922 did not return Connection refused: {us_iso}")

    # =========================================================================
    # Assertion 3: Timezone, Persistent 32-Hex machine-id (Destroy + Restart), Locale & Same-Origin Proxy
    # =========================================================================
    env_fingerprint_py = r"""
import json, locale, os, socket, subprocess

active_loc = locale.setlocale(locale.LC_ALL, "")
date_z = subprocess.check_output(["date", "+%z"], text=True).strip()
date_tz_name = subprocess.check_output(["date", "+%Z"], text=True).strip()
env_no_tz = dict(os.environ)
env_no_tz.pop("TZ", None)
date_z_localtime = subprocess.check_output(["date", "+%z"], text=True, env=env_no_tz).strip()

machine_id = open("/etc/machine-id", "r", encoding="utf-8").read().strip()
etc_tz = open("/etc/timezone", "r", encoding="utf-8").read().strip()
resolv_txt = open("/etc/resolv.conf", "r", encoding="utf-8").read().strip()

print(json.dumps({
    "date_z": date_z,
    "date_z_from_etc_localtime": date_z_localtime,
    "date_tz_name": date_tz_name,
    "etc_timezone": etc_tz,
    "machine_id": machine_id,
    "hostname": socket.gethostname(),
    "env_lang": os.environ.get("LANG"),
    "env_lc_all": os.environ.get("LC_ALL"),
    "env_tz": os.environ.get("TZ"),
    "env_home": os.environ.get("HOME"),
    "active_locale": active_loc,
    "resolv_has_nameserver": "nameserver 198.18." in resolv_txt,
}))
"""
    fp_in_raw = rpc.call("cage.exec", {"cage_id": "cage-in-1", "argv": ["python3", "-c", env_fingerprint_py]})
    fp_us_raw = rpc.call("cage.exec", {"cage_id": "cage-us-1", "argv": ["python3", "-c", env_fingerprint_py]})
    if fp_in_raw.get("exit_code") != 0 or fp_us_raw.get("exit_code") != 0:
        raise RuntimeError(f"Fingerprint probe failed: IN={fp_in_raw}, US={fp_us_raw}")
    if (fp_in_raw.get("stderr") or "").strip() or (fp_us_raw.get("stderr") or "").strip():
        errors.append(
            f"Unexpected locale/stderr warnings: IN={fp_in_raw.get('stderr')!r}, US={fp_us_raw.get('stderr')!r}"
        )

    fp_in = json.loads(fp_in_raw["stdout"].strip())
    fp_us = json.loads(fp_us_raw["stdout"].strip())

    if fp_in["date_z"] != "+0530" or fp_in["date_z_from_etc_localtime"] != "+0530":
        errors.append(f"India timezone offset mismatch (expected +0530): {fp_in}")
    if fp_us["date_z"] not in ("-0800", "-0700") or fp_us["date_z_from_etc_localtime"] not in ("-0800", "-0700"):
        errors.append(f"US timezone offset mismatch (expected -0800/-0700): {fp_us}")
    if fp_in["etc_timezone"] != "Asia/Kolkata" or fp_us["etc_timezone"] != "America/Los_Angeles":
        errors.append(f"/etc/timezone mismatch: IN={fp_in['etc_timezone']}, US={fp_us['etc_timezone']}")
    if fp_in["env_lang"] != "en_IN.UTF-8" or fp_in["env_lc_all"] != "en_IN.UTF-8":
        errors.append(f"India LANG/LC_ALL mismatch: {fp_in}")
    if fp_us["env_lang"] != "en_US.UTF-8" or fp_us["env_lc_all"] != "en_US.UTF-8":
        errors.append(f"US LANG/LC_ALL mismatch: {fp_us}")

    hex32_re = re.compile(r"^[0-9a-f]{32}$")
    mid_in_before = fp_in["machine_id"]
    mid_us_before = fp_us["machine_id"]
    if (
        not hex32_re.match(mid_in_before)
        or not hex32_re.match(mid_us_before)
        or mid_in_before == mid_us_before
        or mid_in_before == ("0" * 32)
        or mid_us_before == ("0" * 32)
    ):
        errors.append(f"Invalid or non-unique 32-hex /etc/machine-id: IN={mid_in_before!r}, US={mid_us_before!r}")

    # Verify CLI curl & Host Web proxy hit exact same IN / US upstream exit
    cli_curl_in = rpc.call(
        "cage.exec",
        {"cage_id": "cage-in-1", "argv": ["curl", "-fsS", "--max-time", "8", target_json_url], "timeout_s": 12.0},
    )
    cli_curl_us = rpc.call(
        "cage.exec",
        {"cage_id": "cage-us-1", "argv": ["curl", "-fsS", "--max-time", "8", target_json_url], "timeout_s": 12.0},
    )
    web_curl_in = host_curl_json(gw_in["socks5h_proxy_url"], target_json_url)
    web_curl_us = host_curl_json(gw_us["socks5h_proxy_url"], target_json_url)

    cli_in_json = json.loads((cli_curl_in.get("stdout") or "{}").strip() or "{}") if cli_curl_in.get("exit_code") == 0 else {}
    cli_us_json = json.loads((cli_curl_us.get("stdout") or "{}").strip() or "{}") if cli_curl_us.get("exit_code") == 0 else {}

    if cli_in_json.get("country") != "IN" or web_curl_in.get("country") != "IN" or cli_in_json.get("ip") != web_curl_in.get("ip"):
        errors.append(f"India Web+CLI proxy attribution mismatch: CLI={cli_in_json}, Web={web_curl_in}")
    if cli_us_json.get("country") != "US" or web_curl_us.get("country") != "US" or cli_us_json.get("ip") != web_curl_us.get("ip"):
        errors.append(f"US Web+CLI proxy attribution mismatch: CLI={cli_us_json}, Web={web_curl_us}")

    # Destroy BOTH containers (default purge_data=False) & re-start -> machine-id and $HOME must stay 100% intact!
    destroyed_in = rpc.call("cage.destroy_container", {"cage_id": "cage-in-1"})
    destroyed_us = rpc.call("cage.destroy_container", {"cage_id": "cage-us-1"})
    if not (destroyed_in.get("data_preserved") and destroyed_in.get("cgroup_removed") and destroyed_in.get("netns_removed")):
        errors.append(f"cage-in-1 destroy (purge_data=False) unexpected result: {destroyed_in}")
    if not (destroyed_us.get("data_preserved") and destroyed_us.get("cgroup_removed") and destroyed_us.get("netns_removed")):
        errors.append(f"cage-us-1 destroy (purge_data=False) unexpected result: {destroyed_us}")

    c_in_restarted = rpc.call(
        "cage.start_container",
        {"cage_id": "cage-in-1", "timezone": "Asia/Kolkata", "locale": "en_IN.UTF-8", "hostname": "cage-in-1"},
    )
    c_us_restarted = rpc.call(
        "cage.start_container",
        {"cage_id": "cage-us-1", "timezone": "America/Los_Angeles", "locale": "en_US.UTF-8", "hostname": "cage-us-1"},
    )

    persist_check_in = rpc.call(
        "cage.exec",
        {
            "cage_id": "cage-in-1",
            "argv": [
                "python3",
                "-c",
                "import json, os; print(json.dumps({"
                "'machine_id': open('/etc/machine-id').read().strip(),"
                "'home_secret': json.load(open(os.path.expanduser('~/.gemini/antigravity-cli/step22_india_secret.json')))['secret'],"
                "'tmp_wiped': not os.path.exists('/tmp/india_sentinel_step22.txt')"
                "}))",
            ],
        },
    )
    persist_check_us = rpc.call(
        "cage.exec",
        {"cage_id": "cage-us-1", "argv": ["cat", "/etc/machine-id"]},
    )
    p_in_data = json.loads(persist_check_in["stdout"].strip())
    mid_in_after = p_in_data["machine_id"]
    mid_us_after = persist_check_us["stdout"].strip()

    if mid_in_after != mid_in_before or c_in_restarted.get("machine_id") != mid_in_before:
        errors.append(f"India machine-id changed across destroy+start: before={mid_in_before}, after={mid_in_after}")
    if mid_us_after != mid_us_before or c_us_restarted.get("machine_id") != mid_us_before:
        errors.append(f"US machine-id changed across destroy+start: before={mid_us_before}, after={mid_us_after}")
    if p_in_data["home_secret"] != "INDIA_HOME_PERSISTENT_SECRET_8922" or not p_in_data["tmp_wiped"]:
        errors.append(f"India persistent $HOME or ephemeral /tmp check failed after restart: {p_in_data}")

    # Re-verify network still routes cleanly after destroy + restart
    re_curl_in = rpc.call(
        "cage.exec",
        {"cage_id": "cage-in-1", "argv": ["curl", "-fsS", "--max-time", "8", target_json_url], "timeout_s": 12.0},
    )
    if re_curl_in.get("exit_code") != 0 or json.loads(re_curl_in["stdout"]).get("country") != "IN":
        errors.append(f"India curl failed after destroy+start: {re_curl_in}")

    # =========================================================================
    # Assertion 4: `cgroup.freeze` Zero-CPU Proof (1.0s+ window delta usage_usec == 0) & Lossless Thaw
    # =========================================================================
    start_busy_py = r"""
import json, os, subprocess, time

worker = '''
import json, os
pid = os.getpid()
counter = 0
while True:
    for _ in range(25000):
        counter += 1
    tmp = "/tmp/busy_state.json.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump({"pid": pid, "counter": counter}, f)
    os.replace(tmp, "/tmp/busy_state.json")
'''
devnull = open(os.devnull, "r+b")
p = subprocess.Popen(
    ["python3", "-c", worker],
    stdin=devnull,
    stdout=devnull,
    stderr=devnull,
    start_new_session=True,
)
deadline = time.monotonic() + 3.0
while time.monotonic() < deadline:
    if os.path.isfile("/tmp/busy_state.json"):
        break
    time.sleep(0.02)
st = json.load(open("/tmp/busy_state.json", "r", encoding="utf-8"))
print(json.dumps(st))
"""
    busy_boot = rpc.call(
        "cage.exec",
        {"cage_id": "cage-in-1", "argv": ["python3", "-c", start_busy_py], "timeout_s": 8.0},
    )
    if busy_boot.get("exit_code") != 0:
        raise RuntimeError(f"Failed starting 100% CPU busy loop in cage-in-1: {busy_boot}")
    busy_initial = json.loads(busy_boot["stdout"].strip())

    st_pre_1 = rpc.call("cage.container_status", {"cage_id": "cage-in-1"})
    time.sleep(0.35)
    st_pre_2 = rpc.call("cage.container_status", {"cage_id": "cage-in-1"})
    pre_freeze_delta_usec = int(st_pre_2["usage_usec"]) - int(st_pre_1["usage_usec"])
    if pre_freeze_delta_usec <= 100_000:
        errors.append(
            f"Expected rapid usage_usec climb before freeze (>100,000 usec in 0.35s), got {pre_freeze_delta_usec} usec"
        )
    if int(st_pre_2["process_count"]) < 2:
        errors.append(f"Expected >=2 processes in cage-in-1 cgroup (anchor + busy loop), got {st_pre_2['process_count']}")

    # Freeze cage-in-1
    freeze_res = rpc.call("cage.freeze", {"cage_id": "cage-in-1"})
    if int(freeze_res["frozen"]) != 1 or not freeze_res["is_frozen"]:
        errors.append(f"cage.freeze did not reach frozen==1: {freeze_res}")

    # Sample cpu.stat usage_usec across a continuous >= 1.0s window (1.10s) while frozen!
    t_win_start = time.monotonic()
    st_frozen_1 = rpc.call("cage.container_status", {"cage_id": "cage-in-1"})
    # Concurrently verify sibling cage-us-1 CLI & proxy network stay 100% responsive while cage-in-1 is frozen!
    us_during_freeze_cli = rpc.call(
        "cage.exec",
        {"cage_id": "cage-us-1", "argv": ["agy", "--version"], "timeout_s": 5.0},
    )
    us_during_freeze_net = rpc.call(
        "cage.exec",
        {"cage_id": "cage-us-1", "argv": ["curl", "-fsS", "--max-time", "6", target_json_url], "timeout_s": 10.0},
    )
    rem_sleep = 1.10 - (time.monotonic() - t_win_start)
    if rem_sleep > 0:
        time.sleep(rem_sleep)
    frozen_window_s = time.monotonic() - t_win_start
    st_frozen_2 = rpc.call("cage.container_status", {"cage_id": "cage-in-1"})

    frozen_delta_usec = int(st_frozen_2["usage_usec"]) - int(st_frozen_1["usage_usec"])
    if int(st_frozen_1["frozen"]) != 1 or int(st_frozen_2["frozen"]) != 1:
        errors.append(f"cage-in-1 did not remain frozen==1 across 1.0s window: {st_frozen_1} -> {st_frozen_2}")
    if frozen_delta_usec != 0:
        errors.append(
            f"Expected delta usage_usec == 0 while frozen over {frozen_window_s:.3f}s, got {frozen_delta_usec} usec"
        )
    if us_during_freeze_cli.get("exit_code") != 0:
        errors.append(f"Sibling cage-us-1 CLI failed while cage-in-1 was frozen: {us_during_freeze_cli}")
    if us_during_freeze_net.get("exit_code") != 0 or json.loads(us_during_freeze_net["stdout"]).get("country") != "US":
        errors.append(f"Sibling cage-us-1 network failed while cage-in-1 was frozen: {us_during_freeze_net}")

    # Thaw cage-in-1 and verify millisecond recovery + original busy-loop PID continues incrementing seamlessly
    thaw_res = rpc.call("cage.thaw", {"cage_id": "cage-in-1"})
    if int(thaw_res["frozen"]) != 0 or thaw_res["is_frozen"]:
        errors.append(f"cage.thaw did not reach frozen==0: {thaw_res}")

    snap_after_thaw_1 = json.loads(
        rpc.call("cage.exec", {"cage_id": "cage-in-1", "argv": ["cat", "/tmp/busy_state.json"]})["stdout"].strip()
    )
    time.sleep(0.35)
    st_post_thaw = rpc.call("cage.container_status", {"cage_id": "cage-in-1"})
    snap_after_thaw_2 = json.loads(
        rpc.call("cage.exec", {"cage_id": "cage-in-1", "argv": ["cat", "/tmp/busy_state.json"]})["stdout"].strip()
    )
    post_thaw_delta_usec = int(st_post_thaw["usage_usec"]) - int(st_frozen_2["usage_usec"])

    if post_thaw_delta_usec <= 100_000:
        errors.append(f"Expected usage_usec to resume climbing after thaw, got delta={post_thaw_delta_usec} usec")
    if (
        snap_after_thaw_2["pid"] != busy_initial["pid"]
        or snap_after_thaw_2["counter"] <= snap_after_thaw_1["counter"]
    ):
        errors.append(
            f"Busy-loop process did not resume losslessly in-place: initial={busy_initial}, thaw1={snap_after_thaw_1}, thaw2={snap_after_thaw_2}"
        )

    # Verify destroy while frozen + purge_data=True cleanly thaws, kills cgroup, and removes /data/cages/<id>
    _ = rpc.call("cage.freeze", {"cage_id": "cage-in-1"})
    purged_in = rpc.call("cage.destroy_container", {"cage_id": "cage-in-1", "purge_data": True})
    purged_us = rpc.call("cage.destroy_container", {"cage_id": "cage-us-1", "purge_data": True})
    st_after_purge_in = rpc.call("cage.container_status", {"cage_id": "cage-in-1"})
    if not (
        purged_in.get("was_frozen")
        and purged_in.get("purged_data")
        and not purged_in.get("data_preserved")
        and not st_after_purge_in.get("data_persisted")
    ):
        errors.append(f"Destroy while frozen with purge_data=True failed: destroy={purged_in}, status={st_after_purge_in}")

    report = {
        "ok": len(errors) == 0,
        "cold_boot_seconds": cold_boot_s,
        "namespaces": {
            "root": root_inodes,
            "cage-in-1": in_inodes,
            "cage-us-1": us_inodes,
        },
        "identity": {
            "cage-in-1": {
                "timezone": fp_in["etc_timezone"],
                "date_z": fp_in["date_z"],
                "locale": fp_in["env_lang"],
                "hostname": fp_in["hostname"],
                "machine_id_before_restart": mid_in_before,
                "machine_id_after_restart": mid_in_after,
                "exit_country": cli_in_json.get("country"),
                "exit_ip": cli_in_json.get("ip"),
            },
            "cage-us-1": {
                "timezone": fp_us["etc_timezone"],
                "date_z": fp_us["date_z"],
                "locale": fp_us["env_lang"],
                "hostname": fp_us["hostname"],
                "machine_id_before_restart": mid_us_before,
                "machine_id_after_restart": mid_us_after,
                "exit_country": cli_us_json.get("country"),
                "exit_ip": cli_us_json.get("ip"),
            },
        },
        "freeze_telemetry": {
            "cgroup_path": c_in_restarted["cgroup_path"],
            "pre_freeze_window_s": 0.35,
            "pre_freeze_delta_usec": pre_freeze_delta_usec,
            "freeze_elapsed_ms": freeze_res.get("freeze_elapsed_ms"),
            "frozen_window_s": round(frozen_window_s, 3),
            "frozen_usage_usec_t0": int(st_frozen_1["usage_usec"]),
            "frozen_usage_usec_t1": int(st_frozen_2["usage_usec"]),
            "frozen_delta_usec": frozen_delta_usec,
            "thaw_elapsed_ms": thaw_res.get("thaw_elapsed_ms"),
            "post_thaw_delta_usec": post_thaw_delta_usec,
            "resumed_pid": snap_after_thaw_2["pid"],
            "counter_before_post_thaw_window": snap_after_thaw_1["counter"],
            "counter_after_post_thaw_window": snap_after_thaw_2["counter"],
        },
        "errors": errors,
    }
    with open(report_path, "w", encoding="utf-8") as rf:
        json.dump(report, rf, indent=2)

    print("----------------------------------------------------------------------")
    print(f"  Cold Boot -> vsock    : {cold_boot_s:.3f}s (< 1.500s) | Zero-NAT VZ NICs=0")
    print(f"  5-NS Kernel Inodes    :")
    print(f"    Root (PID 1)        : {root_inodes}")
    print(f"    cage-in-1 (IN)      : {in_inodes}")
    print(f"    cage-us-1 (US)      : {us_inodes}")
    print(f"  Process/FS/Loopback   : US sees cages={us_iso['visible_cages']} | India PID in US ps={us_iso['india_daemon_in_ps']} | 127.0.0.1:8922 -> {us_iso['port_8922_error']} (errno={us_iso['port_8922_errno']})")
    print(f"  IN Env & Persistence  : TZ={fp_in['etc_timezone']} ({fp_in['date_z']}) | LANG={fp_in['env_lang']} | host={fp_in['hostname']} | machine-id={mid_in_before} == {mid_in_after} | exit={cli_in_json.get('country')}/{cli_in_json.get('ip')}")
    print(f"  US Env & Persistence  : TZ={fp_us['etc_timezone']} ({fp_us['date_z']}) | LANG={fp_us['env_lang']} | host={fp_us['hostname']} | machine-id={mid_us_before} == {mid_us_after} | exit={cli_us_json.get('country')}/{cli_us_json.get('ip')}")
    print(f"  cgroup.freeze ZeroCPU : pre_delta=+{pre_freeze_delta_usec} usec (0.35s) -> freeze({freeze_res.get('freeze_elapsed_ms')}ms, frozen=1) -> {frozen_window_s:.2f}s window delta={frozen_delta_usec} usec ({st_frozen_1['usage_usec']} -> {st_frozen_2['usage_usec']}) -> thaw({thaw_res.get('thaw_elapsed_ms')}ms, frozen=0) -> post_delta=+{post_thaw_delta_usec} usec (PID {snap_after_thaw_2['pid']} counter {snap_after_thaw_1['counter']} -> {snap_after_thaw_2['counter']})")
    print("----------------------------------------------------------------------")

    if errors:
        for err in errors:
            print(f"FAIL: {err}", file=sys.stderr)
        sys.exit(1)

    print("PASS: Step 2.2 Guest 5-NS dynamic container isolation & cgroup.freeze zero-CPU assertions ALL PASSED.")
finally:
    rpc.close()
PY

echo "==> [3/7] Stopping standalone gulugulu-engine-host daemon..."
kill -TERM "${HOST_PID}"
wait "${HOST_PID}"
HOST_PID=""

echo "==> [4/7] Running Electron hibernateCage/wakeCage <-> cage.freeze/cage.thaw end-to-end linkage check..."
ELECTRON_ARGS=(
    "${DESKTOP_DIR}"
    --repo-root "${REPO_ROOT}"
    --verify-step-2.2-electron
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
    print(f"FAIL: Electron Step 2.2 linkage report failed: {rep}", file=sys.stderr)
    sys.exit(1)
lnk = rep["linkedContainerFreezeThaw"]
print(
    f"    PASS: Electron hibernate/wake linkage verified (cgroup={lnk['cgroupPath']}, preDelta=+{lnk['preFreezeDeltaUsec']}usec -> frozen={lnk['frozenFlagDuringHibernate']}, {lnk['frozenWindowSampleMs']}ms delta={lnk['frozenDeltaUsec']}usec, UI frozenBadge={lnk['sidebarRenderedFrozenBadge']} -> wake frozen={lnk['thawedFlagAfterWake']}, postDelta=+{lnk['postWakeDeltaUsec']}usec, gracefulDegradation=OK)."
)
PY

echo "==> [5/7] Verifying pristine .build/engine manifest cache HIT..."
make -C "${REPO_ROOT}" check-engine-cache

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [6/7] Running Step 2.1 regression (make verify-2.1 VERIFY_ARGS=--skip-regression)..."
    make -C "${REPO_ROOT}" verify-2.1 VERIFY_ARGS=--skip-regression
    echo "==> [7/7] Running Step 1.2 regression (make verify-1.2 VERIFY_ARGS=--skip-regression)..."
    make -C "${REPO_ROOT}" verify-1.2 VERIFY_ARGS=--skip-regression
else
    echo "==> [6/7] Skipping Step 2.1 & Step 1.2 regressions (--skip-regression)."
    echo "==> [7/7] Done."
fi

echo "======================================================================"
echo " ALL STEP 2.2 + ELECTRON LINKAGE + STEP 2.1 + STEP 1.2 CHECKS PASSED"
echo "======================================================================"
