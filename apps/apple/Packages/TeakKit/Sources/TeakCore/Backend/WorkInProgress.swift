import Foundation

/// Whether an answer holds a card or job Teak is still working on: the server says so with `isProcessing`.
enum WorkInProgress {
    static func holds(_ data: Data) -> Bool {
        guard let value = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) else {
            return false
        }
        return holds(value, depth: 0)
    }

    static func holds(_ value: Any, depth: Int) -> Bool {
        guard depth <= 4 else { return false }
        if let list = value as? [Any] {
            return list.contains { holds($0, depth: depth + 1) }
        }
        guard let record = value as? [String: Any] else { return false }
        if record["isProcessing"] as? Bool == true { return true }
        return ["items", "job"].contains { key in
            record[key].map { holds($0, depth: depth + 1) } ?? false
        }
    }
}
