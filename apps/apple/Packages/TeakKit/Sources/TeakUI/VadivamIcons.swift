import SwiftUI

// Teak's icons are Vadivam custom symbols in each target's asset catalog
// (`apps/apple/Shared/Vadivam.xcassets`), named like `heart` and `heart-solid`.
// A toolbar, menu, list row or label shows a custom symbol made with
// `Image(_:)` as its title or as nothing, so those go through the platform
// image (`Image(icon:)` and the initializers below). That image keeps the
// body size whatever the font, plus `iconGrowth`, so a large freestanding
// icon, such as the voice memo's record button, stays `Image(_:)`, which
// scales. Widgets keep SwiftUI's own `image:` initializers, which draw them.

/// How many points taller than its natural size a small Vadivam icon draws:
/// Vadivam's open outlines read smaller than SF Symbols at the same size.
private let iconGrowth: CGFloat = 2

public extension Image {
    /// A Vadivam symbol, as a template so tints and foreground styles apply.
    init(icon name: String) {
        #if os(macOS)
        let image = NSImage(named: name) ?? NSImage()
        let reference = image.withSymbolConfiguration(.init(pointSize: 17, weight: .regular))
        let grown = reference.flatMap { reference in
            image.withSymbolConfiguration(.init(pointSize: 17 * (image.size.height + iconGrowth) / reference.size.height,
                                                weight: .regular))
        }
        self.init(nsImage: grown ?? image)
        #else
        let image = UIImage(named: name) ?? UIImage()
        let reference = image.applyingSymbolConfiguration(.init(pointSize: 17))
        let grown = reference.flatMap { reference in
            image.applyingSymbolConfiguration(.init(pointSize: 17 * (image.size.height + iconGrowth) / reference.size.height))
        }
        self.init(uiImage: grown ?? image)
        #endif
        self = renderingMode(.template)
    }
}

public extension Label where Title == Text, Icon == Image {
    init(_ title: String, icon: String) {
        self.init { Text(title) } icon: { Image(icon: icon) }
    }
}

public extension Button where Label == SwiftUI.Label<Text, Image> {
    /// Takes the same plain action SwiftUI's `systemImage:` initializer does, such as a view's method.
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
