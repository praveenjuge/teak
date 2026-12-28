import Foundation

/// The app's version against the oldest one the backend still serves, as
/// `isAppVersionBelow` (packages/shared/service/appVersions.ts) reads them.
public enum AppVersion {
    /// "1.0.97" → [1, 0, 97]; nil for anything but 1–4 dot-separated numbers.
    public static func parse(_ value: String) -> [Int]? {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.wholeMatch(of: /[0-9]{1,6}(\.[0-9]{1,6}){0,3}/) != nil else { return nil }
        return trimmed.split(separator: ".").compactMap { Int($0) }
    }

    /// True only when both versions read and `current` is older than
    /// `minimum`. Missing parts count as 0; a version that doesn't read never
    /// blocks the app.
    public static func isBelow(_ current: String, minimum: String) -> Bool {
        guard let have = parse(current), let need = parse(minimum) else { return false }
        for index in 0..<max(have.count, need.count) {
            let mine = index < have.count ? have[index] : 0
            let oldest = index < need.count ? need[index] : 0
            if mine != oldest { return mine < oldest }
        }
        return false
    }
}
