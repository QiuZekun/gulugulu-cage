import Darwin
import Foundation

/// Snapshot of host physical memory accounting across both the app process
/// and Apple's `com.apple.Virtualization.VirtualMachine` XPC hypervisor process.
public struct HostMemorySample: Sendable, Codable, Equatable {
    public let appPhysFootprintBytes: UInt64
    public let appResidentSizeBytes: UInt64
    public let vmServicePID: Int32?
    public let vmServicePhysFootprintBytes: UInt64
    public let vmServiceResidentSizeBytes: UInt64

    public var totalPhysFootprintBytes: UInt64 {
        appPhysFootprintBytes + vmServicePhysFootprintBytes
    }

    public var totalResidentSizeBytes: UInt64 {
        appResidentSizeBytes + vmServiceResidentSizeBytes
    }

    public var appPhysFootprintMB: Double {
        Double(appPhysFootprintBytes) / (1024.0 * 1024.0)
    }

    public var vmServicePhysFootprintMB: Double {
        Double(vmServicePhysFootprintBytes) / (1024.0 * 1024.0)
    }

    public var totalPhysFootprintMB: Double {
        Double(totalPhysFootprintBytes) / (1024.0 * 1024.0)
    }

    public var totalResidentSizeMB: Double {
        Double(totalResidentSizeBytes) / (1024.0 * 1024.0)
    }
}

public enum MemoryFootprintProbe {
    /// Samples Mach `task_vm_info.phys_footprint` of the current host app AND
    /// `ri_phys_footprint` (`proc_pid_rusage`) of the backing `Virtualization.framework`
    /// XPC service holding `rootfsURL` open.
    public static func sampleEngineFootprint(rootfsURL: URL? = nil) throws -> HostMemorySample {
        let appStats = try sampleCurrentTask()
        let canonicalRootfs = rootfsURL?.resolvingSymlinksInPath().path
        let vzPid = findVirtualMachineServicePID(matchingOpenPath: canonicalRootfs)

        var vzFootprint: UInt64 = 0
        var vzResident: UInt64 = 0
        if let vzPid, let usage = sampleProcessRusage(pid: vzPid) {
            vzFootprint = usage.physFootprint
            vzResident = usage.residentSize
        }

        return HostMemorySample(
            appPhysFootprintBytes: appStats.physFootprint,
            appResidentSizeBytes: appStats.residentSize,
            vmServicePID: vzPid,
            vmServicePhysFootprintBytes: vzFootprint,
            vmServiceResidentSizeBytes: vzResident
        )
    }

    private static func sampleCurrentTask() throws -> (physFootprint: UInt64, residentSize: UInt64) {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(
            MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<natural_t>.size
        )
        let selfPort = task_self_trap()
        let kr: kern_return_t = withUnsafeMutablePointer(to: &info) { infoPtr in
            infoPtr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
                task_info(selfPort, task_flavor_t(TASK_VM_INFO), intPtr, &count)
            }
        }
        guard kr == KERN_SUCCESS else {
            throw NSError(
                domain: NSPOSIXErrorDomain,
                code: Int(kr),
                userInfo: [NSLocalizedDescriptionKey: "task_info(TASK_VM_INFO) failed with kern_return=\(kr)"]
            )
        }
        return (UInt64(info.phys_footprint), UInt64(info.resident_size))
    }

    private static func sampleProcessRusage(pid: Int32) -> (physFootprint: UInt64, residentSize: UInt64)? {
        var rusage = rusage_info_v4()
        let rc = withUnsafeMutablePointer(to: &rusage) { ptr in
            ptr.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { rusagePtr in
                proc_pid_rusage(pid, RUSAGE_INFO_V4, rusagePtr)
            }
        }
        guard rc == 0 else { return nil }
        return (rusage.ri_phys_footprint, rusage.ri_resident_size)
    }

    /// Finds the `com.apple.Virtualization.VirtualMachine` XPC process owned by the current UID
    /// that holds `matchingOpenPath` (e.g. `rootfs.ext4`) open.
    public static func findVirtualMachineServicePID(matchingOpenPath: String?) -> Int32? {
        let maxPids = 4096
        var pids = [Int32](repeating: 0, count: maxPids)
        let bytesReturned = pids.withUnsafeMutableBytes { rawBuf in
            proc_listallpids(rawBuf.baseAddress, Int32(rawBuf.count))
        }
        guard bytesReturned > 0 else { return nil }
        let count = min(maxPids, Int(bytesReturned))
        let myUID = getuid()

        var fallbackCandidate: Int32?
        var pathBuf = [CChar](repeating: 0, count: Int(MAXPATHLEN) * 4)

        for i in 0..<count {
            let pid = pids[i]
            guard pid > 0 else { continue }

            var bsdInfo = proc_bsdinfo()
            let infoSize = proc_pidinfo(
                pid,
                PROC_PIDTBSDINFO,
                0,
                &bsdInfo,
                Int32(MemoryLayout<proc_bsdinfo>.size)
            )
            guard infoSize == Int32(MemoryLayout<proc_bsdinfo>.size),
                  bsdInfo.pbi_uid == myUID
            else {
                continue
            }

            let pathLen = proc_pidpath(pid, &pathBuf, UInt32(pathBuf.count))
            guard pathLen > 0 else { continue }
            let execPath = String(
                decoding: pathBuf.prefix(Int(pathLen)).map { UInt8(bitPattern: $0) },
                as: UTF8.self
            )
            guard execPath.contains("com.apple.Virtualization.VirtualMachine") else {
                continue
            }

            fallbackCandidate = pid
            if let targetPath = matchingOpenPath {
                if processHasOpenFile(pid: pid, targetPath: targetPath) {
                    return pid
                }
            } else {
                return pid
            }
        }

        return matchingOpenPath == nil ? fallbackCandidate : nil
    }

    private static func processHasOpenFile(pid: Int32, targetPath: String) -> Bool {
        let fdBytes = proc_pidinfo(pid, PROC_PIDLISTFDS, 0, nil, 0)
        guard fdBytes > 0 else { return false }
        let fdCount = Int(fdBytes) / MemoryLayout<proc_fdinfo>.size
        var fds = [proc_fdinfo](repeating: proc_fdinfo(), count: fdCount)
        let actualBytes = fds.withUnsafeMutableBytes { rawBuf in
            proc_pidinfo(pid, PROC_PIDLISTFDS, 0, rawBuf.baseAddress, Int32(rawBuf.count))
        }
        guard actualBytes > 0 else { return false }
        let actualCount = Int(actualBytes) / MemoryLayout<proc_fdinfo>.size

        for idx in 0..<actualCount {
            let fd = fds[idx]
            guard fd.proc_fdtype == UInt32(PROX_FDTYPE_VNODE) else { continue }
            var vnodeInfo = vnode_fdinfowithpath()
            let vnodeBytes = proc_pidfdinfo(
                pid,
                fd.proc_fd,
                PROC_PIDFDVNODEPATHINFO,
                &vnodeInfo,
                Int32(MemoryLayout<vnode_fdinfowithpath>.size)
            )
            guard vnodeBytes == Int32(MemoryLayout<vnode_fdinfowithpath>.size) else { continue }
            let openPath = withUnsafePointer(to: &vnodeInfo.pvip.vip_path) { tuplePtr in
                tuplePtr.withMemoryRebound(to: CChar.self, capacity: Int(MAXPATHLEN)) { cStr in
                    String(cString: cStr)
                }
            }
            if URL(fileURLWithPath: openPath).resolvingSymlinksInPath().path == targetPath {
                return true
            }
        }
        return false
    }
}
