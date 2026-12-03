import Foundation

/// Whether an answer shows work that can still change it, so a live view keeps reading: a card with a
/// processing stage pending or in progress (its saved copy too) or a summary marked `isProcessing`, a job running (on its own or under `job`, as an
/// export is), or a summary about to be rebuilt (`isRefreshing`). The web's `lib/workInProgress.ts` reads
/// answers the same way.
enum WorkInProgress {
    static let runningStatuses: Set<String> = [
        "importing", "in_progress", "parsing", "pending", "queued", "running", "undoing", "uploading",
    ]
    private static let runningStages: Set<String> = ["pending", "in_progress"]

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
        if let stages = record["processingStatus"] {
            guard let stages = stages as? [String: Any] else { return false }
            return stages.values.contains { stage in
                ((stage as? [String: Any])?["status"] as? String).map(runningStages.contains) ?? false
            }
        }
        // A card summary says so itself.
        if record["isRefreshing"] as? Bool == true || record["isProcessing"] as? Bool == true { return true }
        if let status = record["status"] as? String, runningStatuses.contains(status) { return true }
        return ["page", "pages", "job"].contains { key in
            record[key].map { holds($0, depth: depth + 1) } ?? false
        }
    }
}
