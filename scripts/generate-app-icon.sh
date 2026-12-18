#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
SVG_PATH="${REPO_ROOT}/Resources/GuluguluCage-icon.svg"
ICNS_OUT="${1:-${REPO_ROOT}/Resources/GuluguluCage.icns}"
PNG_PREVIEW_OUT="${2:-}"

if [[ ! -f "${SVG_PATH}" ]]; then
    echo "ERROR: Source SVG not found at ${SVG_PATH}" >&2
    exit 1
fi

WORK_DIR="$(mktemp -d /tmp/gulugulu-icon-gen.XXXXXX)"
cleanup() {
    rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

MASTER_PNG="${WORK_DIR}/master-1024.png"
ICONSET_DIR="${WORK_DIR}/GuluguluCage.iconset"
mkdir -p "${ICONSET_DIR}"

echo "==> [icon] Rasterizing ${SVG_PATH} -> 1024x1024 32-bit RGBA master PNG..."
swift - "${SVG_PATH}" "${MASTER_PNG}" <<'SWIFT'
import AppKit
import Foundation

let args = CommandLine.arguments
guard args.count >= 3 else {
    fputs("Usage: rasterize <svg> <png>\n", stderr)
    exit(1)
}
let svgURL = URL(fileURLWithPath: args[1])
let outURL = URL(fileURLWithPath: args[2])

guard let svgImage = NSImage(contentsOf: svgURL) else {
    fputs("ERROR: AppKit NSImage failed to load SVG at \(svgURL.path)\n", stderr)
    exit(1)
}

let targetSize = 1024
guard let bitmap = NSBitmapImageRep(
    bitmapDataPlanes: nil,
    pixelsWide: targetSize,
    pixelsHigh: targetSize,
    bitsPerSample: 8,
    samplesPerPixel: 4,
    hasAlpha: true,
    isPlanar: false,
    colorSpaceName: .deviceRGB,
    bytesPerRow: 0,
    bitsPerPixel: 0
) else {
    fputs("ERROR: Failed creating 1024x1024 NSBitmapImageRep\n", stderr)
    exit(1)
}
bitmap.size = NSSize(width: targetSize, height: targetSize)

NSGraphicsContext.saveGraphicsState()
guard let ctx = NSGraphicsContext(bitmapImageRep: bitmap) else {
    fputs("ERROR: Failed creating NSGraphicsContext\n", stderr)
    exit(1)
}
ctx.imageInterpolation = .high
ctx.shouldAntialias = true
NSGraphicsContext.current = ctx

NSColor.clear.setFill()
NSRect(x: 0, y: 0, width: targetSize, height: targetSize).fill()
svgImage.draw(
    in: NSRect(x: 0, y: 0, width: targetSize, height: targetSize),
    from: .zero,
    operation: .sourceOver,
    fraction: 1.0
)
ctx.flushGraphics()
NSGraphicsContext.restoreGraphicsState()

guard let pngData = bitmap.representation(using: .png, properties: [:]) else {
    fputs("ERROR: Failed encoding master PNG\n", stderr)
    exit(1)
}
try pngData.write(to: outURL, options: .atomic)
SWIFT

if [[ -n "${PNG_PREVIEW_OUT}" ]]; then
    mkdir -p "$(dirname "${PNG_PREVIEW_OUT}")"
    cp -f "${MASTER_PNG}" "${PNG_PREVIEW_OUT}"
fi

echo "==> [icon] Slicing Apple Retina .iconset sizes via macOS sips..."
generate_slice() {
    local px="$1"
    local name="$2"
    /usr/bin/sips -s format png -z "${px}" "${px}" "${MASTER_PNG}" --out "${ICONSET_DIR}/${name}" >/dev/null
}

generate_slice 16   "icon_16x16.png"
generate_slice 32   "icon_16x16@2x.png"
generate_slice 32   "icon_32x32.png"
generate_slice 64   "icon_32x32@2x.png"
generate_slice 128  "icon_128x128.png"
generate_slice 256  "icon_128x128@2x.png"
generate_slice 256  "icon_256x256.png"
generate_slice 512  "icon_256x256@2x.png"
generate_slice 512  "icon_512x512.png"
cp -f "${MASTER_PNG}" "${ICONSET_DIR}/icon_512x512@2x.png"

mkdir -p "$(dirname "${ICNS_OUT}")"
echo "==> [icon] Compiling ${ICNS_OUT} via macOS iconutil..."
/usr/bin/iconutil -c icns "${ICONSET_DIR}" -o "${ICNS_OUT}"

ls -lh "${ICNS_OUT}"
