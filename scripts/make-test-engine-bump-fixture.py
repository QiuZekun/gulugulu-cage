#!/usr/bin/env python3
"""
Creates a reproducible bumped-version headless engine fixture (e.g. 0.2.2 -> 0.2.3)
from an existing `.build/engine` directory using APFS CoW (`cp -c`) and surgical
in-place ext4 regular-file data-block updates on `/etc/gulugulu-engine-version` and
`/etc/gulugulu/engine-release.json` (preserving 100% of ext4 metadata & checksums).
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import struct
import subprocess
import sys


def sha256_file(path: str) -> tuple[int, str]:
    h = hashlib.sha256()
    total = 0
    with open(path, "rb") as rf:
        while True:
            chunk = rf.read(4 * 1024 * 1024)
            if not chunk:
                break
            total += len(chunk)
            h.update(chunk)
    return total, h.hexdigest().lower()


def cow_copy(src: str, dst: str) -> None:
    if os.path.exists(dst):
        os.unlink(dst)
    rc = subprocess.run(["/bin/cp", "-c", src, dst], capture_output=True).returncode
    if rc != 0:
        shutil.copy2(src, dst)
    os.chmod(dst, 0o644)


class Ext4InPlaceVersionPatcher:
    def __init__(self, image_path: str) -> None:
        self.image_path = image_path
        self.fd = os.open(image_path, os.O_RDWR)
        sb = os.pread(self.fd, 1024, 1024)
        magic = struct.unpack_from("<H", sb, 0x38)[0]
        if magic != 0xEF53:
            raise RuntimeError(f"Invalid ext4 superblock magic: 0x{magic:04x}")
        log_block_size = struct.unpack_from("<I", sb, 0x18)[0]
        self.block_size = 1024 << log_block_size
        self.inodes_per_group = struct.unpack_from("<I", sb, 0x28)[0]
        self.inode_size = struct.unpack_from("<H", sb, 0x58)[0]
        incompat = struct.unpack_from("<I", sb, 0x60)[0]
        raw_desc_size = struct.unpack_from("<H", sb, 0xFE)[0]
        self.is_64bit = bool(incompat & 0x80)
        self.desc_size = raw_desc_size if (self.is_64bit and raw_desc_size >= 64) else 32
        self.gdt_offset = 2048 if self.block_size == 1024 else self.block_size

    def close(self) -> None:
        if self.fd >= 0:
            os.fsync(self.fd)
            os.close(self.fd)
            self.fd = -1

    def _read_inode(self, ino: int) -> bytes:
        bg = (ino - 1) // self.inodes_per_group
        idx = (ino - 1) % self.inodes_per_group
        gd = os.pread(self.fd, self.desc_size, self.gdt_offset + bg * self.desc_size)
        it_lo = struct.unpack_from("<I", gd, 0x08)[0]
        it_hi = struct.unpack_from("<I", gd, 0x28)[0] if self.desc_size >= 64 else 0
        inode_table_block = it_lo | (it_hi << 32)
        inode_off = inode_table_block * self.block_size + idx * self.inode_size
        return os.pread(self.fd, self.inode_size, inode_off)

    def _collect_extents(self, node_buf: bytes) -> list[tuple[int, int, int]]:
        magic, entries, _max_e, depth, _gen = struct.unpack_from("<HHHHI", node_buf, 0)
        if magic != 0xF30A:
            raise RuntimeError(f"Unexpected extent header magic 0x{magic:04x}")
        out: list[tuple[int, int, int]] = []
        if depth == 0:
            for i in range(entries):
                ee_block, ee_len, ee_start_hi, ee_start_lo = struct.unpack_from(
                    "<IHHI", node_buf, 12 + i * 12
                )
                actual_len = ee_len & 0x7FFF
                phys = ee_start_lo | (ee_start_hi << 32)
                out.append((ee_block, phys, actual_len))
        else:
            for i in range(entries):
                _ei_block, ei_leaf_lo, ei_leaf_hi, _unused = struct.unpack_from(
                    "<IIHH", node_buf, 12 + i * 12
                )
                child_block = ei_leaf_lo | (ei_leaf_hi << 32)
                child_buf = os.pread(
                    self.fd, self.block_size, child_block * self.block_size
                )
                out.extend(self._collect_extents(child_buf))
        out.sort(key=lambda item: item[0])
        return out

    def _inode_blocks_and_size(self, ino: int) -> tuple[int, list[int]]:
        inode = self._read_inode(ino)
        size_lo = struct.unpack_from("<I", inode, 0x04)[0]
        size_hi = struct.unpack_from("<I", inode, 0x6C)[0]
        total_size = size_lo | (size_hi << 32)
        flags = struct.unpack_from("<I", inode, 0x20)[0]
        if not (flags & 0x80000):
            raise RuntimeError(f"Inode {ino} does not use ext4 extents (flags=0x{flags:x})")
        extents = self._collect_extents(inode[0x28 : 0x28 + 60])
        blocks: list[int] = []
        for _lblk, pblk, count in extents:
            for k in range(count):
                blocks.append(pblk + k)
        return total_size, blocks

    def lookup_path(self, abs_path: str) -> int:
        cur_ino = 2
        parts = [p for p in abs_path.strip("/").split("/") if p]
        for comp in parts:
            comp_bytes = comp.encode("utf-8")
            _sz, dir_blocks = self._inode_blocks_and_size(cur_ino)
            found_ino = 0
            for blk in dir_blocks:
                buf = os.pread(self.fd, self.block_size, blk * self.block_size)
                pos = 0
                while pos + 8 <= self.block_size:
                    d_ino, rec_len, name_len, _ftype = struct.unpack_from(
                        "<IHBB", buf, pos
                    )
                    if rec_len < 8:
                        break
                    if d_ino != 0 and name_len == len(comp_bytes):
                        if buf[pos + 8 : pos + 8 + name_len] == comp_bytes:
                            found_ino = d_ino
                            break
                    pos += rec_len
                if found_ino:
                    break
            if not found_ino:
                raise FileNotFoundError(f"Path component {comp!r} not found in {abs_path!r}")
            cur_ino = found_ino
        return cur_ino

    def replace_same_length_in_small_file(
        self, abs_path: str, old_ver: str, new_ver: str
    ) -> None:
        old_b = old_ver.encode("utf-8")
        new_b = new_ver.encode("utf-8")
        if len(old_b) != len(new_b):
            raise ValueError(
                f"In-place ext4 version patch requires equal byte length ({old_ver!r} vs {new_ver!r})"
            )
        ino = self.lookup_path(abs_path)
        fsize, blocks = self._inode_blocks_and_size(ino)
        if not blocks or fsize <= 0 or fsize > self.block_size:
            raise RuntimeError(
                f"Unexpected block layout for {abs_path}: size={fsize}, blocks={blocks}"
            )
        blk_off = blocks[0] * self.block_size
        raw_blk = bytearray(os.pread(self.fd, self.block_size, blk_off))
        content = bytes(raw_blk[:fsize])
        if old_b not in content:
            raise RuntimeError(
                f"Expected {old_ver!r} inside {abs_path}, got {content!r}"
            )
        updated = content.replace(old_b, new_b)
        if len(updated) != fsize:
            raise RuntimeError("Unexpected length change during in-place patch")
        raw_blk[:fsize] = updated
        written = os.pwrite(self.fd, bytes(raw_blk), blk_off)
        if written != self.block_size:
            raise RuntimeError(f"Short pwrite on {abs_path}: {written}")


def main() -> None:
    if len(sys.argv) != 4:
        raise SystemExit(
            f"Usage: {sys.argv[0]} <src_engine_dir> <dst_engine_dir> <target_version>"
        )
    src_dir, dst_dir, target_ver = sys.argv[1:4]
    os.makedirs(dst_dir, exist_ok=True)

    with open(os.path.join(src_dir, "manifest.json"), "r", encoding="utf-8") as mf:
        manifest = json.load(mf)

    src_ver = str(manifest.get("imageVersion") or "").strip()
    if not src_ver:
        raise RuntimeError("Source manifest.json missing imageVersion")

    for fname in ("vmlinuz", "initrd.img", "rootfs.ext4"):
        cow_copy(os.path.join(src_dir, fname), os.path.join(dst_dir, fname))

    dst_rootfs = os.path.join(dst_dir, "rootfs.ext4")
    patcher = Ext4InPlaceVersionPatcher(dst_rootfs)
    try:
        patcher.replace_same_length_in_small_file(
            "/etc/gulugulu-engine-version", src_ver, target_ver
        )
        patcher.replace_same_length_in_small_file(
            "/etc/gulugulu/engine-release.json", src_ver, target_ver
        )
    finally:
        patcher.close()

    rootfs_size, rootfs_sha = sha256_file(dst_rootfs)
    archive_name = manifest["archive"]["filename"]
    dst_archive = os.path.join(dst_dir, archive_name)

    tar_check = subprocess.run(
        ["/usr/bin/tar", "--version"],
        capture_output=True,
        text=True,
        env={**os.environ, "COPYFILE_DISABLE": "1"},
    )
    if "bsdtar" in (tar_check.stdout or "").lower():
        tar_flags = [
            "--format",
            "gnutar",
            "--no-mac-metadata",
            "--uid",
            "0",
            "--gid",
            "0",
            "--uname",
            "root",
            "--gname",
            "root",
        ]
    else:
        tar_flags = ["--format=gnu", "--owner=0", "--group=0", "--numeric-owner"]

    env = {**os.environ, "COPYFILE_DISABLE": "1"}
    tar_proc = subprocess.Popen(
        ["/usr/bin/tar", *tar_flags, "-C", dst_dir, "-cf", "-", "vmlinuz", "initrd.img", "rootfs.ext4"],
        stdout=subprocess.PIPE,
        env=env,
    )
    zstd_bin = shutil.which("zstd") or "/opt/homebrew/bin/zstd"
    zstd_proc = subprocess.Popen(
        [zstd_bin, "-T0", "-1", "-q", "-f", "-o", dst_archive],
        stdin=tar_proc.stdout,
        env=env,
    )
    assert tar_proc.stdout is not None
    tar_proc.stdout.close()
    zstd_rc = zstd_proc.wait()
    tar_rc = tar_proc.wait()
    if tar_rc != 0 or zstd_rc != 0:
        raise RuntimeError(f"Failed packing bumped engine archive (tar={tar_rc}, zstd={zstd_rc})")
    os.chmod(dst_archive, 0o644)

    archive_size, archive_sha = sha256_file(dst_archive)
    bumped_manifest = json.loads(json.dumps(manifest))
    bumped_manifest["imageVersion"] = target_ver
    bumped_manifest["artifacts"]["rootfs"]["sizeBytes"] = rootfs_size
    bumped_manifest["artifacts"]["rootfs"]["sha256"] = rootfs_sha
    bumped_manifest["archive"]["sizeBytes"] = archive_size
    bumped_manifest["archive"]["sha256"] = archive_sha
    bumped_manifest["archive"].pop("downloadUrl", None)

    dst_manifest = os.path.join(dst_dir, "manifest.json")
    with open(dst_manifest, "w", encoding="utf-8") as wf:
        json.dump(bumped_manifest, wf, indent=2)
        wf.write("\n")
    os.chmod(dst_manifest, 0o644)


if __name__ == "__main__":
    main()
