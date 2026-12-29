#if !SWIFT_PACKAGE
import Foundation

private final class InThisFramework {}

extension Bundle {
    /// Where this module's text and constants are. The package's own build makes this; the app builds TeakCore as a framework.
    static let module = Bundle(for: InThisFramework.self)
}
#endif
