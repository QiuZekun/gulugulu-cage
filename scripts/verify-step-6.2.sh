#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
ENGINE_HOST_BIN="${REPO_ROOT}/.build/release/gulugulu-engine-host"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
ENGINE_SRC_DIR="${REPO_ROOT}/guest-image/engine"
MIHOMO_DIR="${REPO_ROOT}/.build/mihomo"
MIHOMO_BIN="${MIHOMO_DIR}/mihomo"
DESKTOP_DIR="${REPO_ROOT}/desktop"
ELECTRON_NATIVE_BIN="${DESKTOP_DIR}/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
MAIN_BUNDLE="${DESKTOP_DIR}/dist/main/index.cjs"
PRELOAD_BUNDLE="${DESKTOP_DIR}/dist/preload/index.cjs"

CUSTOM_SCREENSHOT_DIR="${GULUGULU_STEP62_SCREENSHOT_DIR:-}"
while [[ $# -gt 0 ]]; do
    case "$1" in
        --screenshot-dir)
            CUSTOM_SCREENSHOT_DIR="$2"
            shift 2
            ;;
        --screenshot-dir=*)
            CUSTOM_SCREENSHOT_DIR="${1#--screenshot-dir=}"
            shift
            ;;
        *)
            shift
            ;;
    esac
done

echo "======================================================================"
echo " Gulugulu Cage - Milestone 6 (v1.2) Step 6.2 E2EE Sync & Backup Verify"
echo " Dual-Mac Simulation (Mac A -> Simulated iCloud Drive -> Mac B)"
echo " AES-256-GCM + Cross-Mac Cookie Re-Encryption + CLI & Conflict Guard"
echo "======================================================================"

"${ENGINE_SRC_DIR}/build-engine-image.sh" --ensure "${ENGINE_DIR}"
"${REPO_ROOT}/scripts/fetch-mihomo.sh" --check-cache "${MIHOMO_DIR}"

if [[ ! -x "${ENGINE_HOST_BIN}" ]]; then
    echo "ERROR: Signed gulugulu-engine-host binary not found at ${ENGINE_HOST_BIN}. Run 'make build-engine-host' first." >&2
    exit 1
fi
if [[ ! -x "${MIHOMO_BIN}" ]]; then
    echo "ERROR: Bundled mihomo binary not found at ${MIHOMO_BIN}. Run 'make ensure-mihomo' first." >&2
    exit 1
fi
if [[ ! -x "${ELECTRON_NATIVE_BIN}" ]]; then
    echo "ERROR: Native Electron binary not found at ${ELECTRON_NATIVE_BIN}. Run 'make build-desktop' first." >&2
    exit 1
fi

WORK_DIR="$(mktemp -d /tmp/gulugulu-6.2.XXXXXX)"
USERDATA_MAC_A="${WORK_DIR}/userdata-mac-a"
USERDATA_MAC_B="${WORK_DIR}/userdata-mac-b"
KEYCHAIN_DIR_A="${WORK_DIR}/kc-mac-a"
KEYCHAIN_DIR_B="${WORK_DIR}/kc-mac-b"
KEYCHAIN_MAC_A="${KEYCHAIN_DIR_A}/mac-a.keychain-db"
KEYCHAIN_MAC_B="${KEYCHAIN_DIR_B}/mac-b.keychain-db"
SIMULATED_ICLOUD_ROOT="${WORK_DIR}/simulated-icloud-drive"
HANDOFF_STATE_JSON="${WORK_DIR}/handoff-state.json"
REPORT_MAC_A="${WORK_DIR}/report-mac-a.json"
REPORT_MAC_B="${WORK_DIR}/report-mac-b.json"

if [[ -n "${CUSTOM_SCREENSHOT_DIR}" ]]; then
    SCREENSHOT_DIR="${CUSTOM_SCREENSHOT_DIR}"
else
    SCREENSHOT_DIR="${WORK_DIR}/screenshots"
fi

cleanup() {
    pkill -9 -f "${WORK_DIR}" >/dev/null 2>&1 || true
    if [[ -f "${KEYCHAIN_MAC_A}" ]]; then
        security delete-keychain "${KEYCHAIN_MAC_A}" >/dev/null 2>&1 || true
    fi
    if [[ -f "${KEYCHAIN_MAC_B}" ]]; then
        security delete-keychain "${KEYCHAIN_MAC_B}" >/dev/null 2>&1 || true
    fi
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

mkdir -p \
    "${USERDATA_MAC_A}" \
    "${USERDATA_MAC_B}" \
    "${KEYCHAIN_DIR_A}" \
    "${KEYCHAIN_DIR_B}" \
    "${SIMULATED_ICLOUD_ROOT}" \
    "${SCREENSHOT_DIR}"

echo "==> [1/4] Pre-checking JS bundles via node --check (Anti-Hang Hard Rule #1)..."
node --check "${MAIN_BUNDLE}"
node --check "${PRELOAD_BUNDLE}"
echo "    PASS: Main & Preload Electron bundles passed syntax pre-check."

echo "==> [2/4] Running Dual-Mac (Mac A -> Shared iCloud Dir -> Mac B) E2EE Verification..."
python3 - \
    "${ELECTRON_NATIVE_BIN}" \
    "${DESKTOP_DIR}" \
    "${REPO_ROOT}" \
    "${WORK_DIR}" \
    "${USERDATA_MAC_A}" \
    "${KEYCHAIN_MAC_A}" \
    "${USERDATA_MAC_B}" \
    "${KEYCHAIN_MAC_B}" \
    "${SIMULATED_ICLOUD_ROOT}" \
    "${HANDOFF_STATE_JSON}" \
    "${SCREENSHOT_DIR}" \
    "${REPORT_MAC_A}" \
    "${REPORT_MAC_B}" <<'PY'
from __future__ import annotations

import json
import os
import select
import signal
import socket
import struct
import subprocess
import sys
import threading

(
    electron_bin,
    desktop_dir,
    repo_root,
    work_dir,
    userdata_a,
    keychain_a,
    userdata_b,
    keychain_b,
    icloud_root,
    handoff_json,
    screenshot_dir,
    report_a_path,
    report_b_path,
) = sys.argv[1:14]

RELAY_USER = "hk_pool_user"
RELAY_PASS = "PoolRelaySecret_HK_#7788!"
EXIT_USER = "in_res_user"
EXIT_PASS = "ManualExitKeychainSecret_IN_#9900!"
EXPECTED_EXIT_IP = "103.21.244.88"


def recv_exact(sock: socket.socket, n: int) -> bytes | None:
    data = bytearray()
    while len(data) < n:
        chunk = sock.recv(n - len(data))
        if not chunk:
            return None
        data.extend(chunk)
    return bytes(data)


def socks5_handshake(conn: socket.socket, expected_user: str, expected_pass: str) -> tuple[str, int] | None:
    hdr = recv_exact(conn, 2)
    if not hdr or hdr[0] != 0x05:
        return None
    nmethods = hdr[1]
    methods = recv_exact(conn, nmethods)
    if not methods or 0x02 not in methods:
        conn.sendall(b"\x05\xff")
        return None
    conn.sendall(b"\x05\x02")

    auth_hdr = recv_exact(conn, 2)
    if not auth_hdr or auth_hdr[0] != 0x01:
        return None
    ulen = auth_hdr[1]
    u = recv_exact(conn, ulen)
    plen_b = recv_exact(conn, 1)
    if u is None or not plen_b:
        return None
    p = recv_exact(conn, plen_b[0])
    if p is None:
        return None
    if u.decode("utf-8", "replace") != expected_user or p.decode("utf-8", "replace") != expected_pass:
        conn.sendall(b"\x01\x01")
        return None
    conn.sendall(b"\x01\x00")

    req = recv_exact(conn, 4)
    if not req or req[0] != 0x05 or req[1] != 0x01:
        conn.sendall(b"\x05\x07\x00\x01\x00\x00\x00\x00\x00\x00")
        return None
    atyp = req[3]
    if atyp == 0x01:
        raw_ip = recv_exact(conn, 4)
        if not raw_ip:
            return None
        host = socket.inet_ntoa(raw_ip)
    elif atyp == 0x03:
        ln = recv_exact(conn, 1)
        if not ln:
            return None
        dom = recv_exact(conn, ln[0])
        if not dom:
            return None
        host = dom.decode("utf-8", "replace")
    elif atyp == 0x04:
        raw_ip6 = recv_exact(conn, 16)
        if not raw_ip6:
            return None
        host = socket.inet_ntop(socket.AF_INET6, raw_ip6)
    else:
        return None
    port_b = recv_exact(conn, 2)
    if not port_b:
        return None
    port = struct.unpack("!H", port_b)[0]
    return host, port


def build_dns_reply(query: bytes) -> bytes:
    if len(query) < 16:
        return b"\x00\x00\x81\x81\x00\x00\x00\x00\x00\x00\x00\x00"
    tx = query[:2]
    idx = 12
    while idx < len(query):
        ln = query[idx]
        if ln == 0:
            idx += 1
            break
        if (ln & 0xC0) == 0xC0:
            idx += 2
            break
        idx += 1 + ln
    q_end = idx + 4
    if q_end > len(query):
        return tx + b"\x81\x81\x00\x00\x00\x00\x00\x00\x00\x00"
    qtype = struct.unpack("!H", query[q_end - 4 : q_end - 2])[0]
    question = query[12:q_end]
    if qtype == 1:
        ans = b"\xc0\x0c\x00\x01\x00\x01\x00\x00\x00\x3c\x00\x04" + socket.inet_aton(EXPECTED_EXIT_IP)
        ancount = 1
    elif qtype == 16:
        txt = b"dns_pop=BOM-India;country=IN"
        rdata = bytes([len(txt)]) + txt
        ans = b"\xc0\x0c\x00\x10\x00\x01\x00\x00\x00\x3c" + struct.pack("!H", len(rdata)) + rdata
        ancount = 1
    else:
        ans = b""
        ancount = 0
    header = tx + b"\x81\x80\x00\x01" + struct.pack("!H", ancount) + b"\x00\x00\x00\x00"
    return header + question + ans


def handle_relay_client(conn: socket.socket) -> None:
    try:
        conn.settimeout(15.0)
        res = socks5_handshake(conn, RELAY_USER, RELAY_PASS)
        if not res:
            return
        host, port = res
        up = socket.create_connection((host, port), timeout=10.0)
        conn.sendall(b"\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00")
        sockets = [conn, up]
        while True:
            rlist, _, _ = select.select(sockets, [], [], 15.0)
            if not rlist:
                break
            for s in rlist:
                data = s.recv(65536)
                if not data:
                    up.close()
                    return
                other = up if s is conn else conn
                other.sendall(data)
    except Exception:
        pass
    finally:
        try:
            conn.close()
        except Exception:
            pass


def handle_exit_client(conn: socket.socket) -> None:
    try:
        conn.settimeout(15.0)
        res = socks5_handshake(conn, EXIT_USER, EXIT_PASS)
        if not res:
            return
        host, port = res
        conn.sendall(b"\x05\x00\x00\x01\x00\x00\x00\x00\x00\x00")

        if port == 53:
            while True:
                ln_b = recv_exact(conn, 2)
                if not ln_b:
                    break
                dlen = struct.unpack("!H", ln_b)[0]
                q = recv_exact(conn, dlen)
                if not q:
                    break
                rep = build_dns_reply(q)
                conn.sendall(struct.pack("!H", len(rep)) + rep)
            return

        buf = bytearray()
        while b"\r\n\r\n" not in buf and len(buf) < 65536:
            chunk = conn.recv(8192)
            if not chunk:
                break
            if not buf and chunk[0] == 0x16:
                return
            buf.extend(chunk)
        req_line = buf.decode("latin1", "replace").split("\r\n", 1)[0]
        parts = req_line.split(" ")
        path_str = parts[1] if len(parts) >= 2 else "/"

        if "/json" in path_str:
            payload = json.dumps(
                {
                    "ip": EXPECTED_EXIT_IP,
                    "country": "IN",
                    "country_code": "IN",
                    "city": "Mumbai",
                    "timezone": "Asia/Kolkata",
                    "asn": "AS55836",
                    "org": "Reliance Jio Infocomm",
                    "dns_pop": "BOM-India",
                }
            ).encode("utf-8")
            ctype = "application/json; charset=utf-8"
        else:
            payload = (
                "<!doctype html><html><head><meta charset='utf-8'><title>India Locked</title></head>"
                f"<body><h1>India Cage Online ({EXPECTED_EXIT_IP})</h1></body></html>"
            ).encode("utf-8")
            ctype = "text/html; charset=utf-8"

        resp = (
            "HTTP/1.1 200 OK\r\n"
            f"Content-Type: {ctype}\r\n"
            f"Content-Length: {len(payload)}\r\n"
            "Connection: close\r\n\r\n"
        ).encode("ascii") + payload
        conn.sendall(resp)
    except Exception:
        pass
    finally:
        try:
            conn.close()
        except Exception:
            pass


def start_threaded_listener(handler) -> tuple[socket.socket, int]:
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("127.0.0.1", 0))
    srv.listen(64)
    port = srv.getsockname()[1]

    def accept_loop() -> None:
        while True:
            try:
                c, _ = srv.accept()
            except OSError:
                break
            t = threading.Thread(target=handler, args=(c,), daemon=True)
            t.start()

    threading.Thread(target=accept_loop, daemon=True).start()
    return srv, port


relay_srv, relay_port = start_threaded_listener(handle_relay_client)
exit_srv, exit_port = start_threaded_listener(handle_exit_client)

with open(handoff_json, "w", encoding="utf-8") as f:
    json.dump(
        {
            "workDir": work_dir,
            "proxyFixture": {
                "relayPort": relay_port,
                "relayUsername": RELAY_USER,
                "relayPassword": RELAY_PASS,
                "exitPort": exit_port,
                "exitUsername": EXIT_USER,
                "exitPassword": EXIT_PASS,
                "expectedExitIp": EXPECTED_EXIT_IP,
            },
        },
        f,
        indent=2,
    )


def run_electron_instance(
    *,
    label: str,
    phase: str,
    userdata_dir: str,
    keychain_path: str,
    device_name: str,
    kc_service: str,
    report_path: str,
) -> dict:
    cmd = [
        electron_bin,
        desktop_dir,
        "--repo-root",
        repo_root,
        "--verify-step-6.2",
        "--verify-phase",
        phase,
        "--user-data-dir",
        userdata_dir,
        "--keychain-path",
        keychain_path,
        "--verify-expected-layout",
        handoff_json,
        "--screenshot-dir",
        screenshot_dir,
        "--verify-output",
        report_path,
    ]
    env = os.environ.copy()
    env["GULUGULU_VERIFY_TIMEOUT_MS"] = "180000"
    env["GULUGULU_ICLOUD_ROOT_OVERRIDE"] = icloud_root
    env["GULUGULU_DEVICE_NAME_OVERRIDE"] = device_name
    env["GULUGULU_KEYCHAIN_SERVICE"] = kc_service
    env["GULUGULU_KEYCHAIN_PASSPHRASE"] = f"kc-pass-{phase}-{os.getpid()}"
    env["GULUGULU_OFFLINE_PROBE_URL"] = "http://whoami.cage.test/json"
    env["GULUGULU_ALLOW_TEST_LOOPBACK_UPSTREAM"] = "1"
    env["GULUGULU_MIHOMO_DISABLE_NIC_BIND"] = "1"

    print(f"    -> Launching {label} ({device_name}, phase={phase})...")
    proc = subprocess.Popen(cmd, env=env, start_new_session=True)
    try:
        rc = proc.wait(timeout=190.0)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        print(f"FAIL: {label} timed out after 190s (process group killed).", file=sys.stderr)
        sys.exit(1)
    finally:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass

    if rc != 0 or not os.path.isfile(report_path):
        print(f"FAIL: {label} exited with rc={rc}", file=sys.stderr)
        sys.exit(1)

    rep = json.load(open(report_path, "r", encoding="utf-8"))
    if not rep.get("ok"):
        print(
            f"FAIL: {label} verification report failed:\n{json.dumps(rep, indent=2, ensure_ascii=False)}",
            file=sys.stderr,
        )
        sys.exit(1)
    return rep


try:
    rep_a = run_electron_instance(
        label="Mac A Instance",
        phase="pass1",
        userdata_dir=userdata_a,
        keychain_path=keychain_a,
        device_name="Mac mini (Studio-A)",
        kc_service=f"com.gulugulu.cage.proxy.verify62.macA.{os.getpid()}",
        report_path=report_a_path,
    )

    rep_b = run_electron_instance(
        label="Mac B Instance",
        phase="pass2",
        userdata_dir=userdata_b,
        keychain_path=keychain_b,
        device_name="MacBook Pro (Travel-B)",
        kc_service=f"com.gulugulu.cage.proxy.verify62.macB.{os.getpid()}",
        report_path=report_b_path,
    )
finally:
    relay_srv.close()
    exit_srv.close()

zp = rep_b["macAZeroPlaintextAudit"]
td = rep_b["macATamperAndFirewallDefense"]
mb = rep_b["macBRestoreAudit"]
cf = rep_b["conflictDetectionAudit"]
of = rep_b["offlineFileClosedLoop"]
ui = rep_b["dualThemeAndGeometryAudit"]

assert zp["plaintextCookieHits"] == 0, zp
assert zp["plaintextProxySecretHits"] == 0, zp
assert zp["plaintextCliTokenHits"] == 0, zp
assert zp["sqliteFileCount"] == 0, zp
assert zp["gulucageModeOctal"] == "0600", zp
assert zp["manifestRedactedClean"] is True, zp

assert all(td.values()), td
assert rep_b["macAHibernatedExportVerified"] is True

assert mb["initialDetectedStatus"] == "cloud_only", mb
assert mb["fingerprintSeedExactMatch"] is True, mb
assert mb["keychainExitPasswordExactMatch"] is True, mb
assert mb["cloudSyncSourceCreated"] is True, mb
assert mb["activatedOnlineImmediately"] is True, mb
assert mb["allCookiesExactMatch"] is True, mb
assert mb["hostPrefixCookieSurvived"] is True, mb
assert mb["httpOnlySecureCookiesSurvived"] is True, mb
assert mb["machineIdExactMatch"] is True, mb
assert mb["allCliCredentialsExactMatch"] is True, mb
assert mb["cliPermissions0600Uid1000"] is True, mb
assert mb["excludedCachesAndBinariesAbsent"] is True, mb

assert all(cf.values()), cf
assert of["previewWithoutPassphraseOk"] is True, of
assert of["restoredFromOfflineFileOk"] is True, of
assert of["cookiesAndCliSurvivedOfflineImport"] is True, of
assert ui["settingsEntryAndConflictBadgeRendered"] is True, ui
assert ui["webViewUnmountedWhileSyncModalOpen"] is True, ui
assert ui["webViewRestoredAfterSyncModalClose"] is True, ui
assert ui["zeroOverflowAndZeroClippingAllSamples"] is True, ui

shots = rep_b.get("screenshots", [])
assert len(shots) >= 6, f"Expected >= 6 dual-theme screenshots, got {len(shots)}"
for shot in shots:
    assert os.path.isfile(shot) and os.path.getsize(shot) > 4096, f"Invalid screenshot: {shot}"
    with open(shot, "rb") as f:
        assert f.read(8) == b"\x89PNG\r\n\x1a\n", f"Not a valid PNG: {shot}"

print("----------------------------------------------------------------------")
print(
    f"  Zero-Plaintext Cloud Audit: files={zp['scannedFileCount']} ({zp['scannedTotalBytes']}B) | "
    f"cookieLeaks={zp['plaintextCookieHits']} | proxyLeaks={zp['plaintextProxySecretHits']} | "
    f"cliLeaks={zp['plaintextCliTokenHits']} | sqlite={zp['sqliteFileCount']} | mode={zp['gulucageModeOctal']}"
)
print(
    f"  Tamper & Tar Firewall     : wrongPw={td['wrongPassphraseRejected']} | rawByte={td['ciphertextRawByteTamperRejected']} | "
    f"authTag={td['ciphertextAuthTagTamperRejected']} | headerAAD={td['headerAadCageIdTamperRejected']} | "
    f"tarTraversal={td['hostTarTraversalBlocked'] and td['guestRpcTarTraversalBlocked']} | "
    f"tarSymlink={td['hostTarSymlinkBlocked'] and td['guestRpcTarSymlinkBlocked']}"
)
print(
    f"  Mac B Full Restore        : status={mb['initialDetectedStatus']} ({mb['initialCloudSourceDevice']}) | "
    f"fpSeedMatch={mb['fingerprintSeedExactMatch']} | poolAutoNode={mb['syncedPoolNodeRestoredCount']} | "
    f"onlineIp={mb['activatedExitIp']} | cookies={mb['restoredCookieCount']}/5 (__Host-=OK, HttpOnly=OK) | "
    f"machineId={mb['restoredMachineId'][:12]}... (match={mb['machineIdExactMatch']}) | cliUid1000Mode0600={mb['cliPermissions0600Uid1000']}"
)
print(
    f"  Conflict & Offline Backup : conflictDetected={cf['detectedConflictStatus']} | "
    f"silentPushBlocked={cf['silentPushBlocked']} | silentPullBlocked={cf['silentPullBlocked']} | "
    f"forceResolve={cf['finalStatusSynced']} | offlinePreviewAndImport={of['cookiesAndCliSurvivedOfflineImport']}"
)
print(
    f"  Dual-Theme & Zero Occlude : themes={ui['themesAudited']} | res={ui['resolutionsAudited']} | "
    f"webViewYield={ui['webViewUnmountedWhileSyncModalOpen']}->restore={ui['webViewRestoredAfterSyncModalClose']} | shots={len(shots)}"
)
print("----------------------------------------------------------------------")
PY

echo "==> [3/4] Verifying zero orphan gulugulu-engine-host / mihomo / Electron processes..."
sleep 0.3
if pgrep -f "${WORK_DIR}" >/dev/null 2>&1; then
    echo "FAIL: Orphan Electron/mihomo/daemon process detected referencing ${WORK_DIR}!" >&2
    pgrep -fl "${WORK_DIR}" >&2 || true
    exit 1
fi
make -C "${REPO_ROOT}" check-engine-cache
echo "    PASS: Zero orphan processes & pristine engine rootfs cache confirmed."

echo "==> [4/4] Step 6.2 verification complete."
echo "======================================================================"
echo " ALL STEP 6.2 (AES-256-GCM BACKUP, COOKIE RE-ENCRYPT & ICLOUD) PASSED"
echo "======================================================================"
