import Carbon.HIToolbox
import Foundation

public struct HostKeyboardInputSourceSnapshot: Sendable, Codable, Equatable {
    public let inputSourceID: String
    public let localizedName: String
    public let languages: [String]
    public let isChineseIME: Bool

    public init(
        inputSourceID: String,
        localizedName: String,
        languages: [String],
        isChineseIME: Bool
    ) {
        self.inputSourceID = inputSourceID
        self.localizedName = localizedName
        self.languages = languages
        self.isChineseIME = isChineseIME
    }

    /// Classifies whether a macOS `TISInputSource` represents a Chinese IME (Simplified/Traditional
    /// Apple SCIM/TCIM, Pinyin, Shuangpin, Wubi, Cangjie, Zhuyin, Stroke, Sogou, Rime/Squirrel, WeType, etc.).
    public static func classifyIsChineseIME(
        inputSourceID: String,
        localizedName: String = "",
        languages: [String] = []
    ) -> Bool {
        let lowerID = inputSourceID.lowercased()
        let lowerName = localizedName.lowercased()

        // Explicit non-Chinese ASCII / Latin layouts (e.g. com.apple.keylayout.ABC, US, British)
        if lowerID.contains("com.apple.keylayout.") {
            return false
        }

        let chineseIDTokens = [
            "scim",
            "tcim",
            "pinyin",
            "shuangpin",
            "wubi",
            "cangjie",
            "zhuyin",
            "bopomofo",
            "stroke",
            "sucheng",
            "sogou",
            "rime",
            "squirrel",
            "wetype",
            "weixin",
            "baidu.inputmethod",
            "iflyime",
            "qqinput",
            "chinese"
        ]
        if chineseIDTokens.contains(where: { lowerID.contains($0) || lowerName.contains($0) }) {
            return true
        }

        for lang in languages {
            let norm = lang.lowercased()
            if norm == "zh" || norm.hasPrefix("zh-") || norm.hasPrefix("zh_") || norm.contains("hans") || norm.contains("hant") {
                return true
            }
        }
        return false
    }
}

/// Monitors macOS menu-bar keyboard input source changes via `Carbon.HIToolbox` (`TISCopyCurrentKeyboardInputSource`)
/// and `DistributedNotificationCenter` (`kTISNotifySelectedKeyboardInputSourceChanged`).
///
/// Why this is essential for `VZVirtualMachineView`:
/// When a Mac user presses `Ctrl+Space` or `CapsLock` (中/英), macOS intercepts the shortcut at the host
/// window server to toggle the macOS input source (`ABC` <-> `拼`) and NEVER forwards `Ctrl+Space` to the
/// Linux guest's USB HID keyboard—while `VZVirtualMachineView` only sends raw HID keycodes (`n-i-h-a-o`)
/// rather than macOS `NSTextInputClient` composed text. Synchronizing macOS TIS state -> Guest `fcitx5`
/// over `vsock` makes host `Ctrl+Space` / `中/英` / menu-bar clicks transparently toggle `fcitx5-pinyin`!
@MainActor
public final class HostInputSourceMonitor {
    public var onInputSourceChanged: ((HostKeyboardInputSourceSnapshot) -> Void)?
    private var observerToken: NSObjectProtocol?
    private var lastSnapshot: HostKeyboardInputSourceSnapshot?

    public init() {}

    public static func currentSnapshot() -> HostKeyboardInputSourceSnapshot {
        guard let rawSource = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue() else {
            return HostKeyboardInputSourceSnapshot(
                inputSourceID: "unknown",
                localizedName: "Unknown",
                languages: [],
                isChineseIME: false
            )
        }

        let sourceID: String = {
            guard let ptr = TISGetInputSourceProperty(rawSource, kTISPropertyInputSourceID) else {
                return "unknown"
            }
            return Unmanaged<CFString>.fromOpaque(ptr).takeUnretainedValue() as String
        }()

        let localizedName: String = {
            guard let ptr = TISGetInputSourceProperty(rawSource, kTISPropertyLocalizedName) else {
                return sourceID
            }
            return Unmanaged<CFString>.fromOpaque(ptr).takeUnretainedValue() as String
        }()

        let languages: [String] = {
            guard let ptr = TISGetInputSourceProperty(rawSource, kTISPropertyInputSourceLanguages) else {
                return []
            }
            let cfArray = Unmanaged<CFArray>.fromOpaque(ptr).takeUnretainedValue()
            return (cfArray as? [String]) ?? []
        }()

        let isChinese = HostKeyboardInputSourceSnapshot.classifyIsChineseIME(
            inputSourceID: sourceID,
            localizedName: localizedName,
            languages: languages
        )
        return HostKeyboardInputSourceSnapshot(
            inputSourceID: sourceID,
            localizedName: localizedName,
            languages: languages,
            isChineseIME: isChinese
        )
    }

    @discardableResult
    public func startMonitoring() -> HostKeyboardInputSourceSnapshot {
        stopMonitoring()
        let initial = Self.currentSnapshot()
        lastSnapshot = initial

        let notifName = Notification.Name(kTISNotifySelectedKeyboardInputSourceChanged as String)
        observerToken = DistributedNotificationCenter.default().addObserver(
            forName: notifName,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self else { return }
                let snap = Self.currentSnapshot()
                if snap != self.lastSnapshot {
                    self.lastSnapshot = snap
                    self.onInputSourceChanged?(snap)
                }
            }
        }
        return initial
    }

    public func stopMonitoring() {
        if let token = observerToken {
            DistributedNotificationCenter.default().removeObserver(token)
            observerToken = nil
        }
    }
}
