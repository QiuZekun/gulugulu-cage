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
    echo " Gulugulu Cage - Milestone 2 (v0.2, PRD v1.3) Step 2.4 Verification"
    echo " Multi-Session AF_VSOCK:5001 PTY + kqueue pty.sock + xterm.js (LIVE)"
else
    echo " Gulugulu Cage - Milestone 2 (v0.2, PRD v1.3) Step 2.4 Verification"
    echo " Multi-Session AF_VSOCK:5001 PTY + kqueue pty.sock + xterm.js (MOCK)"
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

echo "==> [1/7] Verifying gulugulu-engine-host signature & starting daemon (engine.sock + pty.sock [0600])..."
codesign --verify --strict "${ENGINE_HOST_BIN}"
ENTITLEMENTS_XML="$(codesign -d --entitlements - --xml "${ENGINE_HOST_BIN}" 2>/dev/null)"
if ! grep -q "com.apple.security.virtualization" <<<"${ENTITLEMENTS_XML}"; then
    echo "FAIL: com.apple.security.virtualization entitlement missing on ${ENGINE_HOST_BIN}" >&2
    exit 1
fi

WORK_DIR="$(mktemp -d /tmp/gulugulu-2.4.XXXXXX)"
SOCK_PATH="${WORK_DIR}/engine.sock"
PTY_SOCK_PATH="${WORK_DIR}/pty.sock"
DAEMON_LOG="${WORK_DIR}/engine-host.log"
RUNTIME_ENGINE_DIR="${WORK_DIR}/runtime-engine"
REPORT_24_JSON="${WORK_DIR}/step24-pty-report.json"
ELECTRON_REPORT_JSON="${WORK_DIR}/step24-electron-report.json"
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

echo "==> [2/7] Verifying idle footprint (<=250 MB), one-click auto cold-boot, multi-cage concurrent PTY binary frames (DATA/RESIZE/EXIT/CLOSE), 5-NS+seccomp+ctty, control-plane decoupling & zero zombies..."
python3 - "${SOCK_PATH}" "${PTY_SOCK_PATH}" "${HOST_PID}" "${RUNTIME_ENGINE_DIR}/rootfs.ext4" "${WORK_DIR}" "${LIVE_MODE}" "${CAGE_IN_PROXY:-}" "${CAGE_US_PROXY:-}" "${REPORT_24_JSON}" <<'PY'
from __future__ import annotations

import concurrent.futures
import json
import os
import socket
import struct
import subprocess
import sys
import threading
import time

(
    sock_path,
    pty_sock_path,
    host_pid_str,
    rootfs_path,
    work_dir,
    live_mode_str,
    live_in_proxy,
    live_us_proxy,
    report_path,
) = sys.argv[1:10]

host_pid = int(host_pid_str)
live_mode = int(live_mode_str) == 1
errors: list[str] = []

PTY_FRAME_DATA = 0x01
PTY_FRAME_RESIZE = 0x02
PTY_FRAME_EXIT = 0x03
PTY_FRAME_CLOSE = 0x04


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


class PtyStreamClient:
    """Binary-framed PTY stream client connected to gulugulu-engine-host `pty.sock`."""

    def __init__(
        self,
        path: str,
        *,
        cage_id: str,
        cols: int = 100,
        rows: int = 30,
        cwd: str | None = None,
        argv: list[str] | None = None,
        term: str = "xterm-256color",
    ) -> None:
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(12.0)
        self.sock.connect(path)
        req: dict = {
            "cage_id": cage_id,
            "cols": cols,
            "rows": rows,
            "term": term,
        }
        if cwd is not None:
            req["cwd"] = cwd
        if argv is not None:
            req["argv"] = argv
        self.sock.sendall((json.dumps(req) + "\n").encode("utf-8"))

        hbuf = bytearray()
        while b"\n" not in hbuf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError(f"PTY socket closed during handshake for {cage_id}")
            hbuf.extend(chunk)
        nl = hbuf.index(b"\n")
        self.handshake = json.loads(bytes(hbuf[:nl]).decode("utf-8"))
        if not self.handshake.get("ok"):
            self.sock.close()
            raise RuntimeError(f"PTY handshake failed for {cage_id}: {self.handshake}")

        self._rx_buf = bytearray(hbuf[nl + 1 :])
        self.output = bytearray()
        self.exit_code: int | None = None
        self._lock = threading.Lock()
        self._closed = False
        self._reader_thread = threading.Thread(target=self._read_loop, daemon=True)
        self._reader_thread.start()

    def _read_loop(self) -> None:
        self.sock.settimeout(None)
        while not self._closed:
            while len(self._rx_buf) >= 5:
                ftype, flen = struct.unpack("!BI", self._rx_buf[:5])
                if len(self._rx_buf) < 5 + flen:
                    break
                payload = bytes(self._rx_buf[5 : 5 + flen])
                del self._rx_buf[: 5 + flen]
                with self._lock:
                    if ftype == PTY_FRAME_DATA:
                        self.output.extend(payload)
                    elif ftype == PTY_FRAME_EXIT:
                        self.exit_code = struct.unpack("!i", payload[:4])[0] if len(payload) >= 4 else 0
                        return
            try:
                chunk = self.sock.recv(65536)
            except OSError:
                return
            if not chunk:
                return
            self._rx_buf.extend(chunk)

    def send_data(self, data: bytes | str) -> None:
        raw = data.encode("utf-8") if isinstance(data, str) else data
        frame = struct.pack("!BI", PTY_FRAME_DATA, len(raw)) + raw
        self.sock.sendall(frame)

    def send_resize(self, cols: int, rows: int) -> None:
        frame = struct.pack("!BIHH", PTY_FRAME_RESIZE, 4, cols, rows)
        self.sock.sendall(frame)

    def send_close(self) -> None:
        self._closed = True
        try:
            self.sock.sendall(struct.pack("!BI", PTY_FRAME_CLOSE, 0))
            self.sock.shutdown(socket.SHUT_RDWR)
        except OSError:
            pass
        try:
            self.sock.close()
        except OSError:
            pass
        self._reader_thread.join(timeout=1.5)

    def text(self) -> str:
        with self._lock:
            return self.output.decode("utf-8", "replace")

    def run_marked(self, tag: str, cmd: str, timeout_s: float = 10.0) -> str:
        start_m = f"__B_{tag}__"
        end_m = f"__E_{tag}__"
        self.send_data(f"printf '__B_%s__\\n' '{tag}'; {cmd}; printf '\\n__E_%s__\\n' '{tag}'\n")
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            txt = self.text()
            s_idx = txt.rfind(start_m)
            if s_idx >= 0:
                e_idx = txt.find(end_m, s_idx + len(start_m))
                if e_idx >= 0:
                    return txt[s_idx + len(start_m) : e_idx].strip()
            time.sleep(0.025)
        raise RuntimeError(f"Timed out running {cmd!r} ({tag}); buffer tail:\n{self.text()[-500:]}")

    def wait_exit(self, timeout_s: float = 5.0) -> int | None:
        deadline = time.monotonic() + timeout_s
        while time.monotonic() < deadline:
            with self._lock:
                if self.exit_code is not None:
                    return self.exit_code
            time.sleep(0.02)
        return self.exit_code


def find_vz_pid(target_rootfs: str) -> int | None:
    proc = subprocess.run(["lsof", "-t", target_rootfs], capture_output=True, text=True)
    pids = [int(x.strip()) for x in (proc.stdout or "").splitlines() if x.strip().isdigit()]
    return pids[-1] if pids else None


def sample_macos_footprint(daemon_pid: int, vz_pid: int) -> dict:
    fp_json = os.path.join(work_dir, "fp_idle_24.json")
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


proj_in_dir = os.path.join(work_dir, "proj-in-pty")
proj_us_dir = os.path.join(work_dir, "proj-us-pty")
os.makedirs(proj_in_dir, exist_ok=True)
os.makedirs(proj_us_dir, exist_ok=True)
with open(os.path.join(proj_in_dir, "in_marker.txt"), "w", encoding="utf-8") as f:
    f.write("INDIA_ONLY_WORKSPACE_24\n")
with open(os.path.join(proj_us_dir, "us_marker.txt"), "w", encoding="utf-8") as f:
    f.write("US_ONLY_WORKSPACE_24\n")

rpc = UnixRPCClient(sock_path)
open_ptys: list[PtyStreamClient] = []
try:
    # -------------------------------------------------------------------------
    # 1. Idle Memory Footprint & Zero-Overhead vsock:5001 Verification (<= 250 MB)
    # -------------------------------------------------------------------------
    st0 = rpc.call("engine.status", {"include_guest_ping": False})
    if st0.get("pty_socket_path") != pty_sock_path or int(st0.get("pty_vsock_port", 0)) != 5001:
        errors.append(f"Unexpected pty_socket_path / pty_vsock_port in engine.status: {st0}")

    started = rpc.call("engine.start")
    cold_boot_s = float(started["cold_boot_seconds"])
    guest_st = started.get("guest_status") or {}
    if cold_boot_s >= 1.5:
        errors.append(f"Cold boot {cold_boot_s:.3f}s exceeded 1.5s limit")
    if int(guest_st.get("user_procs", 0)) != 1 or int(guest_st.get("active_pty_sessions", -1)) != 0:
        errors.append(f"Expected 1 idle userland proc & 0 active PTYs, got {guest_st}")

    time.sleep(0.25)
    vz_pid = find_vz_pid(rootfs_path)
    if not vz_pid:
        raise RuntimeError(f"Could not find VZ PID holding {rootfs_path}")
    idle_fp = sample_macos_footprint(host_pid, vz_pid)
    if not (170.0 <= idle_fp["total_mb"] <= 250.0):
        errors.append(f"Idle phys_footprint {idle_fp['total_mb']:.2f} MB exceeded <= 250.0 MB redline ({idle_fp})")

    # -------------------------------------------------------------------------
    # 2. One-Click Auto Cold-Start (`engine.stop` -> concurrent `cage.ensure_pty_ready`)
    # -------------------------------------------------------------------------
    stopped = rpc.call("engine.stop")
    if stopped.get("vm_running") is not False:
        errors.append(f"Expected engine.stop to stop VM: {stopped}")

    proxy_in = live_in_proxy if live_mode else "mock://in"
    proxy_us = live_us_proxy if live_mode else "mock://us"

    def ensure_one(cid: str, tz: str, loc: str, proxy_u: str, mounts: list[dict]) -> dict:
        c = UnixRPCClient(sock_path)
        try:
            return c.call(
                "cage.ensure_pty_ready",
                {
                    "cage_id": cid,
                    "upstream_proxy": proxy_u,
                    "timezone": tz,
                    "locale": loc,
                    "workspace_mounts": mounts,
                },
            )
        finally:
            c.close()

    t_auto0 = time.monotonic()
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        f_in = pool.submit(
            ensure_one,
            "cage-in-1",
            "Asia/Kolkata",
            "en_IN.UTF-8",
            proxy_in,
            [{"mount_name": "proj-in-pty", "host_path": proj_in_dir, "read_only": False}],
        )
        f_us = pool.submit(
            ensure_one,
            "cage-us-1",
            "America/Los_Angeles",
            "en_US.UTF-8",
            proxy_us,
            [{"mount_name": "proj-us-pty", "host_path": proj_us_dir, "read_only": False}],
        )
        f_nows = pool.submit(
            ensure_one,
            "cage-in-home",
            "Asia/Kolkata",
            "en_IN.UTF-8",
            proxy_in,
            [],
        )
        ready_in = f_in.result()
        ready_us = f_us.result()
        ready_nows = f_nows.result()
    auto_ready_wall_s = round(time.monotonic() - t_auto0, 3)

    if ready_in.get("default_cwd") != "/workspace/proj-in-pty":
        errors.append(f"Expected ready_in.default_cwd == '/workspace/proj-in-pty', got {ready_in}")
    if ready_us.get("default_cwd") != "/workspace/proj-us-pty":
        errors.append(f"Expected ready_us.default_cwd == '/workspace/proj-us-pty', got {ready_us}")
    if ready_nows.get("default_cwd") != "/data/cages/cage-in-home/home":
        errors.append(f"Expected ready_nows.default_cwd == '/data/cages/cage-in-home/home', got {ready_nows}")

    # -------------------------------------------------------------------------
    # 3. Concurrent Multi-Session PTY Verification (2x India + 2x US + 1x Home Fallback)
    # -------------------------------------------------------------------------
    pty_in_1 = PtyStreamClient(pty_sock_path, cage_id="cage-in-1", cols=100, rows=30)
    pty_in_2 = PtyStreamClient(pty_sock_path, cage_id="cage-in-1", cols=90, rows=28)
    pty_us_1 = PtyStreamClient(pty_sock_path, cage_id="cage-us-1", cols=100, rows=30)
    pty_us_2 = PtyStreamClient(pty_sock_path, cage_id="cage-us-1", cols=110, rows=32)
    pty_nows = PtyStreamClient(pty_sock_path, cage_id="cage-in-home", cols=80, rows=24)
    open_ptys.extend([pty_in_1, pty_in_2, pty_us_1, pty_us_2, pty_nows])

    if pty_nows.handshake.get("cwd") != "/data/cages/cage-in-home/home":
        errors.append(f"No-workspace PTY fallback cwd mismatch: {pty_nows.handshake}")

    curl_target = "https://ipinfo.io/json" if live_mode else "http://whoami.cage.test/json"
    audit_one_liner = (
        "python3 -c '"
        "import errno, json, os, socket, subprocess; "
        "ns = {k: os.readlink(f\"/proc/self/ns/{k}\") for k in (\"net\",\"mnt\",\"uts\",\"pid\",\"ipc\")}; "
        "cg = open(\"/proc/self/cgroup\").read().strip(); "
        "ctty_ok = False\n"
        "try:\n"
        "    fd = os.open(\"/dev/tty\", os.O_RDWR); os.close(fd); ctty_ok = True\n"
        "except OSError:\n"
        "    ctty_ok = False\n"
        "vsock_blocked = False\n"
        "try:\n"
        "    s = socket.socket(40, socket.SOCK_STREAM); s.connect((2, 5001)); s.close()\n"
        "except OSError as e:\n"
        "    vsock_blocked = (e.errno == errno.EPERM)\n"
        "dt = subprocess.check_output([\"date\", \"+%Z/%z\"], text=True).strip(); "
        f"ex = json.loads(subprocess.check_output([\"curl\", \"-fsSL\", \"{curl_target}\"], text=True)); "
        "print(json.dumps({"
        "\"uid\": os.getuid(), \"gid\": os.getgid(), \"pid_in_ns\": os.getpid(), \"sid_in_ns\": os.getsid(0), "
        "\"cwd\": os.getcwd(), \"home\": os.environ.get(\"HOME\"), \"term\": os.environ.get(\"TERM\"), "
        "\"colorterm\": os.environ.get(\"COLORTERM\"), \"lang\": os.environ.get(\"LANG\"), \"tz\": os.environ.get(\"TZ\"), "
        "\"path_first\": (os.environ.get(\"PATH\") or \"\").split(\":\")[0], "
        "\"ctty_ok\": ctty_ok, \"vsock_5001_blocked_eperm\": vsock_blocked, \"ns\": ns, \"cgroup\": cg, "
        "\"date\": dt, \"country\": str(ex.get(\"country\") or \"\").upper(), \"ip\": str(ex.get(\"ip\") or \"\"), "
        "\"workspaces\": sorted(os.listdir(\"/workspace\"))"
        "}))'"
    )

    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        fut_a1 = pool.submit(pty_in_1.run_marked, "AUD_IN1", audit_one_liner, 15.0)
        fut_a2 = pool.submit(pty_in_2.run_marked, "AUD_IN2", audit_one_liner, 15.0)
        fut_b1 = pool.submit(pty_us_1.run_marked, "AUD_US1", audit_one_liner, 15.0)
        fut_b2 = pool.submit(pty_us_2.run_marked, "AUD_US2", audit_one_liner, 15.0)
        aud_in1 = json.loads(fut_a1.result().splitlines()[-1].strip())
        aud_in2 = json.loads(fut_a2.result().splitlines()[-1].strip())
        aud_us1 = json.loads(fut_b1.result().splitlines()[-1].strip())
        aud_us2 = json.loads(fut_b2.result().splitlines()[-1].strip())

    c_in_st = rpc.call("cage.container_status", {"cage_id": "cage-in-1"})
    c_us_st = rpc.call("cage.container_status", {"cage_id": "cage-us-1"})

    for label, aud, expected_cid, expected_country, expected_ip, expected_tz, expected_ws, cont_st in (
        ("IN#1", aud_in1, "cage-in-1", "IN", "103.21.244.10", "Asia/Kolkata", ["proj-in-pty"], c_in_st),
        ("IN#2", aud_in2, "cage-in-1", "IN", "103.21.244.10", "Asia/Kolkata", ["proj-in-pty"], c_in_st),
        ("US#1", aud_us1, "cage-us-1", "US", "104.28.14.20", "America/Los_Angeles", ["proj-us-pty"], c_us_st),
        ("US#2", aud_us2, "cage-us-1", "US", "104.28.14.20", "America/Los_Angeles", ["proj-us-pty"], c_us_st),
    ):
        if aud["uid"] != 1000 or aud["gid"] != 1000:
            errors.append(f"{label} expected uid:gid 1000:1000, got {aud}")
        if aud["pid_in_ns"] <= 1 or not aud["ctty_ok"]:
            errors.append(f"{label} pidns / TIOCSCTTY controlling terminal check failed: {aud}")
        if not aud["vsock_5001_blocked_eperm"]:
            errors.append(f"{label} AF_VSOCK:5001 was NOT blocked with EPERM by seccomp inside PTY: {aud}")
        if aud["ns"] != cont_st.get("namespaces"):
            errors.append(f"{label} 5-NS links {aud['ns']} != container anchor namespaces {cont_st.get('namespaces')}")
        if f"cage-{expected_cid}" not in aud["cgroup"]:
            errors.append(f"{label} unexpected cgroup v2 path: {aud['cgroup']!r}")
        if (
            aud["term"] != "xterm-256color"
            or aud["colorterm"] != "truecolor"
            or aud["home"] != f"/data/cages/{expected_cid}/home"
            or aud["tz"] != expected_tz
            or aud["path_first"] != "/usr/local/bin"
        ):
            errors.append(f"{label} environment injection mismatch: {aud}")
        if aud["cwd"] != f"/workspace/{expected_ws[0]}" or aud["workspaces"] != expected_ws:
            errors.append(f"{label} isolated VirtioFS cwd/workspace mismatch: {aud}")
        if aud["country"] != expected_country or ((not live_mode) and aud["ip"] != expected_ip):
            errors.append(f"{label} exit identity mismatch: {aud}")

    if "+0530" not in aud_in1["date"]:
        errors.append(f"Expected +0530 offset in India PTY date output, got {aud_in1['date']!r}")
    if not any(off in aud_us1["date"] for off in ("-0800", "-0700")):
        errors.append(f"Expected -0800/-0700 offset in US PTY date output, got {aud_us1['date']!r}")

    # -------------------------------------------------------------------------
    # 4. RESIZE (132x42) -> TIOCSWINSZ / SIGWINCH -> `stty size` == `42 132`
    # -------------------------------------------------------------------------
    pty_in_1.send_resize(132, 42)
    time.sleep(0.05)
    stty_out = pty_in_1.run_marked("RESIZE_CHK", "stty size").splitlines()[-1].strip()
    if stty_out != "42 132":
        errors.append(f"Expected 'stty size' == '42 132' after RESIZE(132, 42), got {stty_out!r}")

    # -------------------------------------------------------------------------
    # 5. `agy --version`, `Ctrl+C` (\x03) SIGINT Interruption, & `0x03 EXIT` Frame Code
    # -------------------------------------------------------------------------
    agy_ver = pty_us_1.run_marked("AGY_VER", "agy --version").splitlines()[-1].strip()
    if not agy_ver or "." not in agy_ver:
        errors.append(f"Unexpected agy --version in PTY: {agy_ver!r}")

    pty_in_2.send_data(
        "python3 -c 'import signal, sys, time; "
        "signal.signal(signal.SIGINT, lambda *_: (print(\"CTRL_C_SIGINT_OK\", flush=True), sys.exit(130))); "
        "print(\"WAITING_CTRL_C\", flush=True); time.sleep(20)'\n"
    )
    t_wait = time.monotonic() + 5.0
    while "WAITING_CTRL_C" not in pty_in_2.text() and time.monotonic() < t_wait:
        time.sleep(0.02)
    pty_in_2.send_data(b"\x03")
    t_sig = time.monotonic() + 5.0
    while "CTRL_C_SIGINT_OK" not in pty_in_2.text() and time.monotonic() < t_sig:
        time.sleep(0.02)
    post_sig = pty_in_2.run_marked("AFTER_SIGINT", "echo BASH_SURVIVED_CTRL_C")
    if "CTRL_C_SIGINT_OK" not in pty_in_2.text() or "BASH_SURVIVED_CTRL_C" not in post_sig:
        errors.append("Ctrl+C (\\x03) failed to interrupt foreground job or killed parent shell")

    # Verify `0x03 EXIT` frame returns exact child exit code (e.g. 42)
    pty_exit42 = PtyStreamClient(
        pty_sock_path,
        cage_id="cage-in-1",
        argv=["/bin/bash", "-lc", "printf 'EXIT_42_PAYLOAD\\n'; exit 42"],
    )
    open_ptys.append(pty_exit42)
    rc42 = pty_exit42.wait_exit(timeout_s=5.0)
    if rc42 != 42 or "EXIT_42_PAYLOAD" not in pty_exit42.text():
        errors.append(f"Expected 0x03 EXIT code 42 with full stdout drained, got rc={rc42}, text={pty_exit42.text()!r}")
    pty_exit42.send_close()
    open_ptys.remove(pty_exit42)

    # -------------------------------------------------------------------------
    # 6. Control-Plane Decoupling: High-Throughput `vsock:5001` Stream vs `vsock:5000` Ping RTT
    # -------------------------------------------------------------------------
    ping_rtts_ms: list[float] = []
    pty_us_2.send_data("seq 1 25000\n")
    for _ in range(8):
        t_p0 = time.monotonic()
        _ = rpc.call("engine.status", {"include_guest_ping": True})
        ping_rtts_ms.append((time.monotonic() - t_p0) * 1000.0)
        time.sleep(0.01)
    _ = pty_us_2.run_marked("SEQ_DONE", "echo HIGH_THROUGHPUT_DONE", timeout_s=10.0)
    max_ping_during_flood_ms = round(max(ping_rtts_ms), 2)
    if max_ping_during_flood_ms >= 80.0:
        errors.append(
            f"Control plane vsock:5000 ping delayed ({max_ping_during_flood_ms}ms >= 80ms) during vsock:5001 flood"
        )

    # -------------------------------------------------------------------------
    # 7. Send `0x04 CLOSE` to all PTYs & Assert Zero Zombies / Zero Orphans / Zero Leaked PTYs
    # -------------------------------------------------------------------------
    # Spawn a background `sleep 60 &` inside pty_in_1 before closing to prove session-tree SIGHUP/SIGTERM cleanup!
    _ = pty_in_1.run_marked("BG_JOB", "sleep 60 & echo BG_SPAWNED_$!")
    for p_client in list(open_ptys):
        p_client.send_close()
    open_ptys.clear()

    reap_deadline = time.monotonic() + 4.0
    while time.monotonic() < reap_deadline:
        st_after = rpc.call("engine.status", {"include_guest_ping": True})
        g_after = st_after.get("guest_status") or {}
        in_after = rpc.call("cage.container_status", {"cage_id": "cage-in-1"})
        us_after = rpc.call("cage.container_status", {"cage_id": "cage-us-1"})
        nows_after = rpc.call("cage.container_status", {"cage_id": "cage-in-home"})
        if (
            int(st_after.get("active_pty_sessions", -1)) == 0
            and int(g_after.get("active_pty_sessions", -1)) == 0
            and int(in_after.get("process_count", -1)) == 1
            and int(us_after.get("process_count", -1)) == 1
            and int(nows_after.get("process_count", -1)) == 1
        ):
            break
        time.sleep(0.05)

    st_final = rpc.call("engine.status", {"include_guest_ping": True})
    g_final = st_final.get("guest_status") or {}
    in_final = rpc.call("cage.container_status", {"cage_id": "cage-in-1"})
    us_final = rpc.call("cage.container_status", {"cage_id": "cage-us-1"})
    nows_final = rpc.call("cage.container_status", {"cage_id": "cage-in-home"})

    if (
        int(st_final.get("active_pty_sessions", -1)) != 0
        or int(g_final.get("active_pty_sessions", -1)) != 0
        or int(in_final.get("process_count", -1)) != 1
        or int(us_final.get("process_count", -1)) != 1
        or int(nows_final.get("process_count", -1)) != 1
    ):
        errors.append(
            f"Leaked PTY session or orphan process after CLOSE: hostActive={st_final.get('active_pty_sessions')}, "
            f"guestActive={g_final.get('active_pty_sessions')}, inProcs={in_final.get('cgroup_pids')}, usProcs={us_final.get('cgroup_pids')}"
        )

    report = {
        "ok": len(errors) == 0,
        "cold_boot_seconds": cold_boot_s,
        "idle_footprint": idle_fp,
        "auto_ready_wall_seconds": auto_ready_wall_s,
        "india_pty_audit": aud_in1,
        "us_pty_audit": aud_us1,
        "resize_stty_size": stty_out,
        "agy_version": agy_ver,
        "exit_frame_code_test": rc42,
        "max_control_ping_during_pty_flood_ms": max_ping_during_flood_ms,
        "post_close_cgroup_process_counts": {
            "cage-in-1": in_final.get("process_count"),
            "cage-us-1": us_final.get("process_count"),
            "cage-in-home": nows_final.get("process_count"),
        },
        "errors": errors,
    }
    with open(report_path, "w", encoding="utf-8") as rf:
        json.dump(report, rf, indent=2)

    print("----------------------------------------------------------------------")
    print(f"  Idle Host Footprint   : {idle_fp['total_mb']:.2f} MB <= 250.0 MB {idle_fp['processes_mb']} (coldBoot={cold_boot_s:.3f}s)")
    print(f"  Auto Cold-Start Ready : 3 cages concurrent ensure_pty_ready from stopped VM in {auto_ready_wall_s:.3f}s")
    print(f"  5-NS + Seccomp + CTTY : IN({aud_in1['date']}, {aud_in1['country']}/{aud_in1['ip']}, cwd={aud_in1['cwd']}) | US({aud_us1['date']}, {aud_us1['country']}/{aud_us1['ip']}, cwd={aud_us1['cwd']})")
    print(f"  PTY Protocol & Flood  : RESIZE(132x42)->'{stty_out}' | agy={agy_ver} | Ctrl+C SIGINT OK | EXIT(42)->{rc42} | vsock:5000 max ping during flood={max_ping_during_flood_ms}ms")
    print(f"  Zero-Zombie Teardown  : active_pty_sessions=0 | cgroup procs after CLOSE: IN={in_final.get('process_count')}, US={us_final.get('process_count')}, HOME={nows_final.get('process_count')}")
    print("----------------------------------------------------------------------")

    if errors:
        for e in errors:
            print(f"FAIL: {e}", file=sys.stderr)
        sys.exit(1)
finally:
    for p_client in open_ptys:
        p_client.send_close()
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
echo "    PASS: Clean SIGTERM shutdown & both engine.sock + pty.sock unlinked."

echo "==> [4/7] Running Electron xterm.js multi-tab split terminal + WebContentsView geometry & dual-cage same-origin check..."
ELECTRON_ARGS=(
    "${DESKTOP_DIR}"
    --repo-root "${REPO_ROOT}"
    --verify-step-2.4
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
    print(f"FAIL: Electron Step 2.4 verification failed: {json.dumps(rep, indent=2)}", file=sys.stderr)
    sys.exit(1)
in_a = rep["dualCageSameOrigin"]["india"]
us_a = rep["dualCageSameOrigin"]["us"]
feat = rep["ptyFeaturesAndCleanReap"]
print(
    f"    PASS: Electron xterm.js + WebContentsView verified "
    f"(IN Web/PTY={in_a['webJsTimezone']}=={in_a['ptyDateTzAndOffset']} & {in_a['webExitIp']}=={in_a['ptyExitIp']}, "
    f"US Web/PTY={us_a['webJsTimezone']}=={us_a['ptyDateTzAndOffset']} & {us_a['webExitIp']}=={us_a['ptyExitIp']}, "
    f"stty='{feat['resize132x42SttyOutput']}', agyTUI={feat['agyShortcutLaunched']}[{feat['agyRealTuiBufferType']}/{feat['agyRealTuiRendererMode']}], "
    f"manualBashAgy={feat['agyManualFromBashRendered']}, titleReuse={feat['agyTabTitleReusedAfterClose']}, "
    f"closeSync={feat['activePtySessionsMatchedAfterTabClose']}, balloon={feat['balloonTargetDuringPtyMB']}->{feat['balloonTargetIdleReclaimedMB']}MB, "
    f"focusSafe={feat['terminalFocusPreservedAgainstWebView']}, agyVer={feat['agyVersionInXterm']}, "
    f"Ctrl+C={feat['ctrlCSigintInterrupted']}, Cmd+C={feat['cmdCCopiedSelection']}, Cmd+K={feat['cmdKClearedBuffer']}, "
    f"tabIsolation={feat['perCageTabIsolationVerified']}, geometryAligned={rep['allGeometryAligned']})."
)
PY

echo "==> [5/7] Verifying pristine .build/engine manifest cache HIT..."
make -C "${REPO_ROOT}" check-engine-cache

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [6/7] Running Step 2.3 regression (make verify-2.3 --skip-regression)..."
    make -C "${REPO_ROOT}" verify-2.3 VERIFY_ARGS=--skip-regression
    echo "==> [7/7] Running Step 1.2 regression (make verify-1.2 --skip-regression, idle phys_footprint <= 250 MB & kqueue Kill Switch)..."
    make -C "${REPO_ROOT}" verify-1.2 VERIFY_ARGS=--skip-regression
else
    echo "==> [6/7] Skipping Step 2.3 & Step 1.2 regressions (--skip-regression)."
    echo "==> [7/7] Done."
fi

echo "======================================================================"
echo " ALL STEP 2.4 + XTERM.JS SPLIT VIEW + STEP 2.3 & 1.2 REGRESSIONS PASSED"
echo "======================================================================"
