#if !SWIFT_PACKAGE
import Foundation

private final class InThisFramework {}

extension Bundle {
    /// Where this module's fonts are. The package's own build makes this; the app builds TeakUI as a framework.
    static let module = Bundle(for: InThisFramework.self)
}
#endif
