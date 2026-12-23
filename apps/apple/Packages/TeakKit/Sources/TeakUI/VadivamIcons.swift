import SwiftUI

// Teak's icons are Vadivam custom symbols in each target's asset catalog
// (`apps/apple/Shared/Vadivam.xcassets`), named like `heart` and `heart-solid`.
// A toolbar, menu, list row or label shows a custom symbol made with
// `Image(_:)` as its title or as nothing, so those go through the platform
// image (`Image(icon:)` and the initializers below). That image keeps the
// body size whatever the font, plus `iconGrowth`, so a large freestanding
// icon, such as the voice memo's record button, stays `Image(_:)`, which
// scales. Widgets keep SwiftUI's own `image:` initializers, which draw them.

#if os(macOS)
private let iconGrowth: CGFloat = 3
#else
private let iconGrowth: CGFloat = 2
#endif

#if os(macOS)
private typealias PlatformIcon = NSImage
#else
private typealias PlatformIcon = UIImage
#endif

/// The icons made so far. A card's swipe actions and menu make several each time a tile scrolls in, and sizing one
/// is slow. `NSCache` locks itself.
nonisolated(unsafe) private let icons = NSCache<NSString, PlatformIcon>()

public extension Image {
    init(icon name: String) {
        let icon: PlatformIcon
        if let made = icons.object(forKey: name as NSString) {
            icon = made
        } else {
            icon = Self.makeIcon(name)
            icons.setObject(icon, forKey: name as NSString)
        }
        #if os(macOS)
        self.init(nsImage: icon)
        #else
        self.init(uiImage: icon)
        #endif
        self = renderingMode(.template)
    }

    private static func makeIcon(_ name: String) -> PlatformIcon {
        #if os(macOS)
        let image = NSImage(named: name) ?? NSImage()
        let reference = image.withSymbolConfiguration(.init(pointSize: 17, weight: .regular))
        let grown = reference.flatMap { reference in
            image.withSymbolConfiguration(.init(pointSize: 17 * (image.size.height + iconGrowth) / reference.size.height,
                                                weight: .regular))
        }
        #else
        let image = UIImage(named: name) ?? UIImage()
        let reference = image.applyingSymbolConfiguration(.init(pointSize: 17))
        let grown = reference.flatMap { reference in
            image.applyingSymbolConfiguration(.init(pointSize: 17 * (image.size.height + iconGrowth) / reference.size.height))
        }
        #endif
        return grown ?? image
    }
}

public extension Label where Title == Text, Icon == Image {
    init(_ title: String, icon: String) {
        self.init { Text(title) } icon: { Image(icon: icon) }
    }
}

public extension Button where Label == SwiftUI.Label<Text, Image> {
    init(_ title: String, icon: String, role: ButtonRole? = nil, action: @escaping () -> Void) {
        // A button runs its action on the main actor, where the view made it.
        nonisolated(unsafe) let action = action
        self.init(role: role, action: { action() }) { SwiftUI.Label(title, icon: icon) }
    }
}

public extension Menu where Label == SwiftUI.Label<Text, Image> {
    init(_ title: String, icon: String, @ViewBuilder content: () -> Content) {
        self.init(content: content) { SwiftUI.Label(title, icon: icon) }
    }
}

public extension ContentUnavailableView where Label == SwiftUI.Label<Text, Image>, Description == Text, Actions == EmptyView {
    /// Its large icon scales with the font, so it takes `Image(_:)`, which draws here.
    init(_ title: String, icon: String, description: Text) {
        self.init { SwiftUI.Label(title, image: icon) } description: { description }
    }
}
