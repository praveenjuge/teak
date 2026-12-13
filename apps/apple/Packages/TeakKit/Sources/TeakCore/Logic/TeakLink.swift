import Foundation

public enum TeakLink: Hashable, Sendable {
    case save(String)
    case connect
    case card(String)
    case newNote
    case voiceMemo
    case photos
    case camera
    case files

    public static let scheme = "teak"

    public init?(_ url: URL) {
        guard url.scheme?.lowercased() == Self.scheme else { return nil }
        let path = url.pathComponents.filter { $0 != "/" }
        switch url.host()?.lowercased() {
        case "save": self = .save(SaveLink.text(from: url.absoluteString))
        case "connect": self = .connect
        case "card":
            guard path.count == 1, let id = path.first, Self.isCardId(id) else { return nil }
            self = .card(id)
        case "new-note" where path.isEmpty: self = .newNote
        case "voice-memo" where path.isEmpty: self = .voiceMemo
        case "photos" where path.isEmpty: self = .photos
        case "camera" where path.isEmpty: self = .camera
        case "files" where path.isEmpty: self = .files
        default: return nil
        }
    }

    public var url: URL {
        var components = URLComponents()
        components.scheme = Self.scheme
        switch self {
        case let .save(text):
            components.host = "save"
            // `SaveLink` reads `+` as a space, so it's escaped along with everything else.
            let allowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")
            components.percentEncodedQuery = "text=" + (text.addingPercentEncoding(withAllowedCharacters: allowed) ?? "")
        case .connect: components.host = "connect"
        case let .card(id):
            components.host = "card"
            components.path = "/" + id
        case .newNote: components.host = "new-note"
        case .voiceMemo: components.host = "voice-memo"
        case .photos: components.host = "photos"
        case .camera: components.host = "camera"
        case .files: components.host = "files"
        }
        return components.url!
    }

    public static func isCardId(_ value: String) -> Bool {
        value.wholeMatch(of: /[a-z0-9]{16,64}/) != nil
    }
}
