#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
APP_BUNDLE="${REPO_ROOT}/.build/GuluguluSpike.app"
APP_BIN="${APP_BUNDLE}/Contents/MacOS/GuluguluSpikeApp"
ENGINE_DIR="${REPO_ROOT}/.build/engine"
MANIFEST_PATH="${ENGINE_DIR}/manifest.json"
ARCHIVE_PATH="${ENGINE_DIR}/gulugulu-engine-arm64.tar.zst"
ROOTFS_PATH="${ENGINE_DIR}/rootfs.ext4"
POLICY_OVERLAY_PATH="${REPO_ROOT}/guest-image/engine/overlay/etc/chromium/policies/managed/gulugulu_lock.json"

SKIP_REGRESSION=0
LIVE_MODE=0
EXTRA_ARGS=()
for arg in "$@"; do
    if [[ "${arg}" == "--skip-regression" ]]; then
        SKIP_REGRESSION=1
    else
        if [[ "${arg}" == "--live" ]]; then
            LIVE_MODE=1
        fi
        EXTRA_ARGS+=("${arg}")
    fi
done

echo "======================================================================"
echo " Gulugulu Cage - Milestone 1 (v0.1) Step 1.2 Automated Verification"
echo "======================================================================"

if [[ ! -f "${MANIFEST_PATH}" || ! -f "${ARCHIVE_PATH}" || ! -f "${ROOTFS_PATH}" ]]; then
    echo "==> [0/6] Engine artifacts missing in ${ENGINE_DIR}; building gulugulu-engine..."
    "${REPO_ROOT}/guest-image/engine/build-engine-image.sh" "${ENGINE_DIR}"
fi

if [[ ! -x "${APP_BIN}" ]]; then
    echo "ERROR: Signed app binary not found at ${APP_BIN}. Run 'make build-app' first." >&2
    exit 1
fi

echo "==> [1/6] Validating gulugulu_lock.json anti-drift policy & 4 managed bookmarks..."
python3 - "${POLICY_OVERLAY_PATH}" <<'PY'
import json
import sys

policy_path = sys.argv[1]
with open(policy_path, "r", encoding="utf-8") as f:
    pol = json.load(f)

errors: list[str] = []
if pol.get("DefaultGeolocationSetting") != 2:
    errors.append(f"DefaultGeolocationSetting must be 2, got {pol.get('DefaultGeolocationSetting')!r}")
if pol.get("WebRtcIPHandlingPolicy") != "disable_non_proxied_udp":
    errors.append("WebRtcIPHandlingPolicy must be 'disable_non_proxied_udp'")
if pol.get("WebRtcIPHandling") != "disable_non_proxied_udp":
    errors.append("WebRtcIPHandling must be 'disable_non_proxied_udp' for Chromium M140+ active enforcement")
if pol.get("DnsOverHttpsMode") != "off":
    errors.append(f"DnsOverHttpsMode must be 'off', got {pol.get('DnsOverHttpsMode')!r}")
if pol.get("QuicAllowed") is not False:
    errors.append(f"QuicAllowed must be false, got {pol.get('QuicAllowed')!r}")
if pol.get("BookmarkBarEnabled") is not True:
    errors.append(f"BookmarkBarEnabled must be true, got {pol.get('BookmarkBarEnabled')!r}")

bookmarks = [b for b in (pol.get("ManagedBookmarks") or []) if isinstance(b, dict) and "url" in b]
expected_bookmarks = [
    ("Gemini", "https://gemini.google.com/app"),
    ("AI Studio", "https://aistudio.google.com"),
    ("查账号归属地", "https://policies.google.com/terms"),
    ("IP/DNS 泄漏自检", "https://browserleaks.com/ip"),
]
actual_pairs = [(b.get("name"), b.get("url")) for b in bookmarks]
if actual_pairs != expected_bookmarks:
    errors.append(f"ManagedBookmarks mismatch:\n  expected={expected_bookmarks}\n  actual={actual_pairs}")

for quiet_key in ("DefaultBrowserSettingEnabled", "MetricsReportingEnabled", "PromotionsEnabled"):
    if pol.get(quiet_key) is not False:
        errors.append(f"{quiet_key} must be false, got {pol.get(quiet_key)!r}")

if errors:
    for e in errors:
        print(f"FAIL: {e}", file=sys.stderr)
    sys.exit(1)

print("    PASS: gulugulu_lock.json JSON schema, anti-drift locks & 4 managed bookmarks verified.")
PY

echo "==> [2/6] Verifying .app bundle signature & virtualization entitlement..."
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
REPORT_JSON="${WORK_DIR}/report_12.json"
FP_ACTIVE_JSON="${WORK_DIR}/fp_engine_step12.json"
VZ_SOCK_TXT="${WORK_DIR}/vz_sockets.txt"
RUNTIME_ENGINE_DIR="${WORK_DIR}/runtime-engine"
RUNTIME_ROOTFS_PATH="${RUNTIME_ENGINE_DIR}/rootfs.ext4"
mkdir -p "${CKPT_DIR}" "${RUNTIME_ENGINE_DIR}"

for fname in vmlinuz initrd.img rootfs.ext4 manifest.json; do
    cp -c "${ENGINE_DIR}/${fname}" "${RUNTIME_ENGINE_DIR}/${fname}" 2>/dev/null \
        || cp "${ENGINE_DIR}/${fname}" "${RUNTIME_ENGINE_DIR}/${fname}"
done

wait_for_file() {
    local target="$1"
    local timeout_iters="${2:-1800}" # 90s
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

echo "==> [3/6] Launching formal gulugulu-engine (4 vCPUs, 4096 MB max, 5-NS Chromium + fcitx5-pinyin + Mac HID E2E)..."
"${APP_BIN}" \
    --headless-verify-1.2 \
    --repo-root "${REPO_ROOT}" \
    --engine-dir "${RUNTIME_ENGINE_DIR}" \
    --checkpoint-dir "${CKPT_DIR}" \
    --report-json "${REPORT_JSON}" \
    "${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"}" &
APP_PID=$!

wait_for_file "${CKPT_DIR}/1_step12_verified.ready"
VZ_PID="$(lsof -t "${RUNTIME_ROOTFS_PATH}" | tail -n 1)"
if [[ -z "${VZ_PID}" ]]; then
    echo "FAIL: Could not locate com.apple.Virtualization.VirtualMachine PID holding ${RUNTIME_ROOTFS_PATH}" >&2
    exit 1
fi

echo "==> [4/6] Sampling dual-Chromium Engine Host phys_footprint via /usr/bin/footprint (App PID=${APP_PID}, VZ PID=${VZ_PID})..."
/usr/bin/footprint --noCategories -p "${APP_PID}" -p "${VZ_PID}"
/usr/bin/footprint -j "${FP_ACTIVE_JSON}" -p "${APP_PID}" -p "${VZ_PID}" >/dev/null
ACTIVE_FP_INFO="$(extract_footprint_bytes_json "${FP_ACTIVE_JSON}")"
lsof -nP -a -p "${VZ_PID}" -i >"${VZ_SOCK_TXT}" 2>/dev/null || true
touch "${CKPT_DIR}/1_step12_verified.ack"

wait "${APP_PID}"
APP_PID=""

echo "==> [5/6] Evaluating Step 1.2 Go/No-Go assertions..."
python3 - "${REPORT_JSON}" "${ACTIVE_FP_INFO}" "${VZ_SOCK_TXT}" <<'PY'
import json
import sys

report_path, fp_raw, vz_sock_path = sys.argv[1:4]
with open(report_path, "r", encoding="utf-8") as f:
    rep = json.load(f)

fp_info = json.loads(fp_raw)
with open(vz_sock_path, "r", encoding="utf-8") as f:
    vz_socks = [ln.strip() for ln in f if ln.strip() and not ln.startswith("COMMAND")]

errors: list[str] = []

# 1. Zero-NAT & Cold Boot < 4.0s
if int(rep["configuredNetworkDevices"]) != 0:
    errors.append(f"Expected 0 VZ network devices (Zero-NAT), got {rep['configuredNetworkDevices']}")
if vz_socks:
    errors.append(f"Hypervisor opened unexpected IP sockets: {vz_socks}")

wayland_s = float(rep["coldBootWaylandReadySeconds"])
if wayland_s >= 4.0:
    errors.append(f"Cold boot -> Wayland ready took {wayland_s:.3f}s (limit < 4.000s)")

s12 = rep["step12Verify"]
flags = s12["chromium_flags"]
for fk in (
    "ozone_wayland",
    "enable_wayland_ime",
    "wayland_text_input_v3",
    "disable_gpu_swrast",
    "enable_zero_copy",
    "enable_smooth_scrolling",
    "no_sandbox_absent",
):
    if not flags.get(fk):
        errors.append(f"Chromium runtime flag assertion failed for {fk}: {flags}")

# 2. Managed Policy & 4 Bookmarks in cage mntns + live Chromium chrome://policy
inside = s12["inside_cage"]
if inside.get("leaked_privileged_wayland_globals"):
    errors.append(f"Cage Wayland socket leaked privileged globals: {inside['leaked_privileged_wayland_globals']}")
if not inside.get("has_text_input_v3"):
    errors.append("Cage Wayland socket did not expose zwp_text_input_manager_v3 for IME")
if not inside.get("fcitx_dbus_hidden") or not inside.get("root_sway_hidden"):
    errors.append(f"Privileged /run/sway sockets visible inside cage mntns: {inside}")

pol_file = inside["policy_file"]
bms_file = [b for b in (pol_file.get("ManagedBookmarks") or []) if b.get("url")]
if (
    pol_file.get("DefaultGeolocationSetting") != 2
    or pol_file.get("DnsOverHttpsMode") != "off"
    or pol_file.get("QuicAllowed") is not False
    or pol_file.get("BookmarkBarEnabled") is not True
    or len(bms_file) != 4
):
    errors.append(f"In-cage gulugulu_lock.json mismatch: {pol_file}")

cpol = s12["chrome_policy_active"]
for pk in (
    "DefaultGeolocationSetting",
    "WebRtcDisableNonProxiedUdp",
    "DnsOverHttpsModeOff",
    "QuicAllowedFalse",
    "BookmarkBarEnabledTrue",
    "ManagedBookmarksLoaded",
    "DefaultBrowserSettingDisabled",
    "MetricsReportingDisabled",
):
    if not cpol.get(pk):
        errors.append(f"chrome://policy did not enforce mandatory {pk}: {cpol}")

bm_map = cpol.get("Bookmarks") or {}
for bname in ("Gemini", "AI Studio", "查账号归属地", "IP/DNS 泄漏自检"):
    if not bm_map.get(bname):
        errors.append(f"chrome://policy missing managed bookmark {bname!r}: {bm_map}")

# 3. Wayland Native fcitx5-pinyin Chinese Input E2E
ime_init = s12["ime_before"]
ime_pin = s12["ime_during_pinyin"]
ime_back = s12["ime_after_toggle_back"]
ime_e2e = s12["ime_e2e"]

if not ime_init.get("fcitx5_running") or not ime_init.get("remote_check_ok"):
    errors.append(f"fcitx5 daemon or fcitx5-remote not ready: {ime_init}")
if not ime_init.get("waylandim_loaded") or not ime_init.get("pinyin_configured") or not ime_init.get("cjk_font_configured"):
    errors.append(f"fcitx5 Wayland frontend / pinyin / CJK font config incomplete: {ime_init}")
if not ime_init.get("alt_space_trigger_configured") or not ime_init.get("shift_l_trigger_configured"):
    errors.append(f"fcitx5 fallback trigger keys (Alt+space / Shift_L) missing: {ime_init}")
if ime_pin.get("active_im_name") != "pinyin" or int(ime_pin.get("remote_state", 0)) != 2:
    errors.append(f"Ctrl+Space did not activate fcitx5 pinyin engine: {ime_pin}")
if not ime_e2e.get("contains_nihao_hanzi"):
    errors.append(f"Pinyin 'nihao ' did not commit Chinese '你好' into Chromium textarea: {ime_e2e}")
if ime_back.get("active_im_name") != "keyboard-us" or not ime_e2e.get("english_appended_cleanly"):
    errors.append(f"Second Ctrl+Space did not toggle cleanly back to English input: ime={ime_back}, e2e={ime_e2e}")

# 3B. Host -> Guest `set_ime_state` vsock RPC + Chinese typing E2E + Carbon TIS InputSource sync + Alt+Space fallback
if not ime_e2e.get("rpc_set_ime_on_active") or not ime_e2e.get("rpc_contains_zhongwen_hanzi"):
    errors.append(f"set_ime_state(active=True) RPC failed to activate pinyin & commit '中文': {ime_e2e}")
if not ime_e2e.get("rpc_set_ime_off_inactive") or not ime_e2e.get("rpc_english_appended_cleanly"):
    errors.append(f"set_ime_state(active=False) RPC failed to switch back to keyboard-us & append 'abc': {ime_e2e}")
if not ime_e2e.get("rpc_toggle_cycle_ok"):
    errors.append(f"set_ime_state(action='toggle') cycle failed: {ime_e2e}")
if not ime_e2e.get("alt_space_fallback_ok"):
    errors.append(f"Option+Space (Alt+space) fallback trigger key failed to toggle fcitx5: {ime_e2e}")

host_ime = rep.get("hostIMESyncAudit") or {}
if not host_ime.get("classificationChecksOK"):
    errors.append(f"Host Carbon TIS Chinese/English input source classifier failed: {host_ime}")
if (host_ime.get("hostVsockSetIMEOn") or {}).get("active_im_name") != "pinyin":
    errors.append(f"Swift Host vsock.setIMEState(active: true) did not switch Guest to pinyin: {host_ime}")
if (host_ime.get("hostVsockSetIMEOff") or {}).get("active_im_name") != "keyboard-us":
    errors.append(f"Swift Host vsock.setIMEState(active: false) did not switch Guest to keyboard-us: {host_ime}")
if (host_ime.get("hostVsockToggleIME") or {}).get("active_im_name") != "pinyin":
    errors.append(f"Swift Host vsock.setIMEState(action: 'toggle') did not toggle Guest to pinyin: {host_ime}")

# 4. Mac Command Shortcuts E2E (`SUPER_L` -> Sway XKB `Control` -> Chromium)
mac = s12["mac_shortcuts_e2e"]
if not mac.get("xkb_swap_configured") or not mac.get("cmd_q_nop_configured") or not mac.get("cmd_nav_configured"):
    errors.append(f"Sway XKB Mac shortcut config missing: {mac}")
if not mac.get("ctrl_modifier_received_from_super"):
    errors.append(f"Physical Mac Cmd (SUPER_L) was not mapped to Control modifier in Chromium: {mac}")
if not mac.get("copy_cut_paste_ok"):
    errors.append(f"Mac Cmd+A / Cmd+X / Cmd+V E2E failed: {mac}")
if not mac.get("undo_ok"):
    errors.append(f"Mac Cmd+Z Undo E2E failed: {mac}")
if not mac.get("cmd_t_opened_tab"):
    errors.append(f"Mac Cmd+T did not open a new tab: baseline={mac.get('baseline_tabs')}, after_t={mac.get('tabs_after_cmd_t')}")
if not mac.get("cmd_w_closed_tab"):
    errors.append(f"Mac Cmd+W did not close active tab cleanly: baseline={mac.get('baseline_tabs')}, after_w={mac.get('tabs_after_cmd_w')}")
if not mac.get("sway_alive_after_cmd_q") or not mac.get("chromium_alive_after_cmd_q"):
    errors.append(f"Accidental Mac Cmd+Q killed Sway or Chromium instead of being swallowed: {mac}")

# 5. Viewport Zero Black Bars (Arbitrary Aspect Ratio 2336x1320 @ 2x -> 1168x660) & Scroll Fluency
vf = s12["viewport_and_fluency"]
if not vf.get("zero_black_bars"):
    errors.append(f"Initial viewport had borders/gaps/black bars: {vf}")

uw_outputs = rep.get("ultrawideResizeOutputs") or []
v1_uw = next((o for o in uw_outputs if o.get("name") == "Virtual-1"), {})
if v1_uw.get("pixel_width") != 2336 or v1_uw.get("pixel_height") != 1320:
    errors.append(f"Virtual-1 failed arbitrary aspect-ratio resize to 2336x1320: {uw_outputs}")
if (
    int(rep.get("ultrawideWindowWidth", 0)) != int(v1_uw.get("logical_width", -1))
    or int(rep.get("ultrawideWindowHeight", 0)) != int(v1_uw.get("logical_height", -1))
):
    errors.append(
        f"Chromium window did not edge-fit {v1_uw.get('logical_width')}x{v1_uw.get('logical_height')} logical viewport "
        f"after 2336x1320@2x resize (got {rep.get('ultrawideWindowWidth')}x{rep.get('ultrawideWindowHeight')})"
    )

rperf = vf["render_perf"]
if int(rperf.get("cjk_canvas_nonzero_pixels", 0)) < 100:
    errors.append(f"CJK font glyph rendering check failed (nonzero pixels={rperf.get('cjk_canvas_nonzero_pixels')})")
if float(rperf.get("estimated_fps", 0.0)) < 20.0:
    errors.append(f"Scroll animation FPS too low: {rperf}")

sw = rep["switchStats"]
if float(sw.get("p99RttMs", 999.0)) >= 100.0:
    errors.append(f"Workspace switch P99 {sw.get('p99RttMs')}ms >= 100ms")

print("----------------------------------------------------------------------")
print(f"  Engine & VM           : gulugulu-engine v{rep['manifest']['imageVersion']} | {rep['configuredCPUCount']} vCPUs | {rep['configuredMemoryMB']} MB max | VZ NICs={rep['configuredNetworkDevices']} (Zero-NAT)")
print(f"  Cold Boot -> Wayland  : vsock={rep['coldBootVsockReadySeconds']:.3f}s -> Wayland={wayland_s:.3f}s (< 4.000s) | Dual Chromium={rep['launchGUI'].get('launch_elapsed_ms', 0):.0f}ms")
print(f"  chrome://policy Lock  : Geo=2(Block) | WebRTC=disable_non_proxied_udp | DoH=off | QUIC=false | Telemetry/DefaultBrowser=off")
print(f"  Managed Bookmarks (4) : BookmarkBarEnabled=true -> {list(bm_map.keys())}")
print(f"  Wayland fcitx5-pinyin : pid={ime_init.get('fcitx5_pid')} | Ctrl+Space -> {ime_pin.get('active_im_name')}(state={ime_pin.get('remote_state')}) -> typed 'nihao ' => '{ime_e2e.get('chinese_committed_text')}'")
print(f"                          2nd Ctrl+Space -> {ime_back.get('active_im_name')}(state={ime_back.get('remote_state')}) -> typed 'ok' => '{ime_e2e.get('after_ctrl_space_english_toggle')}'")
host_is = (host_ime.get("currentHostInputSource") or {})
print(f"  Host<->Guest IME Sync : macOS TIS='{host_is.get('inputSourceID')}' (zh={host_is.get('isChineseIME')}) | set_ime_state(on)->'zhongwen '=>'{ime_e2e.get('rpc_chinese_committed_text')}' -> (off)+'abc'=>'{ime_e2e.get('rpc_after_off_text')}' | Option+Space=OK")
print(f"  Mac Cmd Shortcuts E2E : Cmd+A/X='{mac.get('after_cmd_a_cmd_x')}' -> 2x Cmd+V='{mac.get('after_double_cmd_v')}' -> Cmd+Z='{mac.get('after_cmd_z')}'")
print(f"                          Cmd+T tabs {mac.get('baseline_tabs')}->{mac.get('tabs_after_cmd_t')} | Cmd+W tabs->{mac.get('tabs_after_cmd_w')} | Cmd+Q guard alive=(Sway={mac.get('sway_alive_after_cmd_q')}, Chromium={mac.get('chromium_alive_after_cmd_q')})")
print(f"  Zero-Black-Bar Resize : 1920x1200 -> 2336x1320 px (Chromium window={rep['ultrawideWindowWidth']}x{rep['ultrawideWindowHeight']} == Virtual-1 {v1_uw.get('logical_width')}x{v1_uw.get('logical_height')} @ 2x, border=none)")
print(f"  Fluency & Switch      : Scroll rAF ~{rperf.get('estimated_fps')} FPS (avg {rperf.get('avg_frame_ms')}ms/frame, CJK pixels={rperf.get('cjk_canvas_nonzero_pixels')}) | Switch median={sw['medianRttMs']:.2f}ms")
print(f"  Active Host Footprint : /usr/bin/footprint = {fp_info['total_mb']:.2f} MB {fp_info['processes_mb']}")
print("----------------------------------------------------------------------")

if errors:
    for err in errors:
        print(f"FAIL: {err}", file=sys.stderr)
    sys.exit(1)

print("PASS: Step 1.2 Chromium policies, bookmarks, Mac keymap, fcitx5-pinyin & viewport fluency ALL PASSED.")
PY

if [[ "${SKIP_REGRESSION}" -eq 0 ]]; then
    echo "==> [6/6] Running Step 1.1 & Step 0.1 baseline regression checks..."
    "${REPO_ROOT}/scripts/verify-step-1.1.sh" --skip-regression
    make -C "${REPO_ROOT}" verify-0.1
else
    echo "==> [6/6] Skipping Step 1.1 & Step 0.1 regressions (--skip-regression)."
fi

echo "======================================================================"
echo " ALL STEP 1.2, STEP 1.1 & STEP 0.1 VERIFICATIONS PASSED"
echo "======================================================================"
