import AVKit
import SwiftUI
import TeakCore
import TeakUI

struct CardTile: View {
    let card: CardSummary
    let width: Double
    var isSelected: Bool?
    var isTrashed = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content
            // A link shows its match above its title; other cards under what they show.
            if card.type != .link, let match = card.highlightMatch { HighlightExcerpt(match: match).padding(.bottom, 12) }
        }
            .frame(width: width, alignment: .leading)
            .background(.background.secondary, in: shape)
            .clipShape(shape)
            .overlay(alignment: isSelected == nil ? .topTrailing : .bottomTrailing) { badge }
            .opacity(isTrashed ? 0.6 : 1)
            .contentShape(shape)
            .accessibilityRepresentation { Text(accessibilityText) }
    }

    private var shape: some Shape { RoundedRectangle(cornerRadius: CardGrid.tileRadius, style: .continuous) }

    @ViewBuilder private var badge: some View {
        if let isSelected {
            Image(systemName: isSelected ? "checkmark.circle.fill" : "circle")
                .font(.allo(.title3))
                .symbolRenderingMode(.palette)
                .foregroundStyle(isSelected ? .white : .secondary, isSelected ? Color.accentColor : .clear)
                .background(.background, in: .circle)
                .padding(8)
                .shadow(color: .black.opacity(0.2), radius: 2, y: 1)
                .contentTransition(.symbolEffect(.replace))
        } else if card.favorited {
            Image(systemName: "heart.fill")
                .font(.allo(.footnote))
                .foregroundStyle(.red)
                .padding(badgeOnMedia ? 6 : 0)
                .background { if badgeOnMedia { Circle().fill(.regularMaterial) } }
                .padding(badgeOnMedia ? 4 : 10)
                .shadow(color: .black.opacity(0.2), radius: 2, y: 1)
        }
    }

    private var badgeOnMedia: Bool { [.image, .video].contains(card.type) || imageURL != nil }

    private var badgeInset: Double { isSelected == nil && card.favorited ? 18 : 0 }

    private var mediaHeight: Double { (width / CardGrid.tileImageRatio(card)).rounded() }
    private var imageURL: URL? { SafeURL.sanitize(CardGrid.tileImageURL(card)) }
    private var placeholderURL: URL? { SafeURL.sanitize(card.placeholderUrl) }

    @ViewBuilder private var content: some View {
        switch card.type {
        case .link:
            VStack(alignment: .leading, spacing: 0) {
                if let imageURL {
                    RemoteImage(imageURL, placeholder: placeholderURL)
                        .frame(width: width, height: mediaHeight)
                        .overlay(alignment: .bottomLeading) {
                            if let price { PricePill(text: price).padding(8) }
                        }
                    if let match = card.highlightMatch { HighlightExcerpt(match: match) }
                    TileFooter(title: card.title, isDone: card.isDone, doneLabel: doneLabel)
                } else {
                    if let match = card.highlightMatch { HighlightExcerpt(match: match) }
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            if card.isDone { DoneBadge(label: doneLabel) }
                            Text(card.title).font(.allo(.subheadline).weight(.medium)).lineLimit(2)
                        }
                        HStack {
                            if let host = SafeURL.hostname(card.url) {
                                Text(host).font(.allo(.footnote)).foregroundStyle(.secondary).lineLimit(1)
                            }
                            Spacer(minLength: 4)
                            if let price { Text(price).font(.allo(.footnote).weight(.medium)).monospacedDigit() }
                        }
                    }
                    .padding(14)
                    .padding(.trailing, badgeInset)
                }
            }
        case .image:
            RemoteImage(imageURL, placeholder: placeholderURL)
                .frame(width: width, height: mediaHeight)
        case .video:
            VideoTileMedia(card: card, url: imageURL, placeholder: placeholderURL)
                .frame(width: width, height: mediaHeight)
        case .document:
            VStack(alignment: .leading, spacing: 0) {
                if let imageURL {
                    RemoteImage(imageURL, placeholder: placeholderURL)
                        .frame(width: width, height: mediaHeight)
                }
                TileFooter(title: card.title.isEmpty ? (card.fileName ?? tr("native.card.preview.attachment")) : card.title, symbol: "doc")
            }
        case .audio:
            WaveformView(seed: card.id)
                .frame(height: 56)
                .padding(.horizontal, 14)
        case .palette:
            if let colors = card.colors, !colors.isEmpty {
                HStack(spacing: 0) {
                    ForEach(Array(colors.prefix(12).enumerated()), id: \.offset) { _, hex in
                        Rectangle().fill(Color(hex: hex) ?? .gray)
                    }
                }
                .frame(height: 56)
            } else {
                TileText(text: card.title, trailingInset: badgeInset)
            }
        case .quote:
            VStack(spacing: 0) {
                Image(systemName: "quote.opening").font(.allo(.footnote)).foregroundStyle(.tertiary).padding(.vertical, 8)
                Text(card.previewText ?? tr("cards.types.quote"))
                    .font(.allo(.subheadline).weight(.medium))
                    .multilineTextAlignment(.center)
                    .lineLimit(4)
                    .padding(.horizontal, 14)
                Image(systemName: "quote.closing").font(.allo(.footnote)).foregroundStyle(.tertiary).padding(.vertical, 8)
            }
            .frame(maxWidth: .infinity)
        case .text:
            TileText(text: card.previewText.map(MarkdownBlocks.plainText) ?? card.title, trailingInset: badgeInset)
        }
    }

    private var price: String? { card.linkPrice?.formatted() }
    private var doneLabel: String { LinkDone.badgeLabel(card.linkCategory) }

    private var accessibilityText: String {
        var parts = [card.type.label, card.title]
        if card.isDone { parts.append(doneLabel) }
        if let price { parts.append(price) }
        if card.favorited { parts.append(tr("native.library.tile.favorite")) }
        if let match = card.highlightMatch {
            let label = tr(match.isNote ? "native.library.highlightMatch.note" : "native.library.highlightMatch.quote")
            parts.append("\(label): \(match.text)")
        }
        return parts.joined(separator: ", ")
    }
}

private struct TileText: View {
    let text: String
    var trailingInset = 0.0

    var body: some View {
        Text(text)
            .font(.allo(.subheadline).weight(.medium))
            .lineLimit(3)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .padding(.trailing, trailingInset)
    }
}

private struct DoneBadge: View {
    let label: String

    var body: some View {
        Image(systemName: "checkmark.circle.fill")
            .font(.allo(.footnote))
            .foregroundStyle(.green)
            .accessibilityLabel(label)
            .accessibilityIdentifier("tile.done")
    }
}

private struct PricePill: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.allo(.caption).weight(.semibold))
            .monospacedDigit()
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(.regularMaterial, in: .capsule)
    }
}

/// The highlight a search matched, in search results only: two lines of its passage or its note, with the matched
/// word marked in highlight yellow, as on the web.
private struct HighlightExcerpt: View {
    let match: HighlightMatch
    @Environment(\.colorScheme) private var colorScheme

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: match.isNote ? "text.bubble" : "highlighter")
                .font(.allo(.caption))
                .foregroundStyle(.secondary)
            Text(excerpt)
                .font(.allo(.caption))
                .foregroundStyle(.secondary)
                .lineLimit(2)
        }
        .padding(.horizontal, 14)
        .padding(.top, 10)
    }

    private var excerpt: AttributedString {
        let parts = match.parts
        var word = AttributedString(parts.match)
        // The web's `--highlight`, light and dark.
        word.backgroundColor = colorScheme == .dark
            ? Color(red: 0x61 / 255, green: 0x49 / 255, blue: 0x0C / 255).opacity(0.6)
            : Color(red: 1, green: 0xEB / 255, blue: 0x94 / 255)
        word.foregroundColor = .primary
        return AttributedString(parts.before) + word + AttributedString(parts.after)
    }
}

private struct TileFooter: View {
    let title: String
    var symbol: String?
    var isDone = false
    var doneLabel = ""

    var body: some View {
        HStack(spacing: 8) {
            if isDone { DoneBadge(label: doneLabel) }
            if let symbol { Image(systemName: symbol).font(.allo(.footnote)).foregroundStyle(.secondary) }
            Text(title).font(.allo(.footnote).weight(.medium)).lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
    }
}

private struct VideoTileMedia: View {
    let card: CardSummary
    let url: URL?
    let placeholder: URL?
    @Environment(AppModel.self) private var app
    @State private var isHovering = false
    @State private var videoURL: URL?

    var body: some View {
        ZStack {
            RemoteImage(url, placeholder: placeholder)
            if isHovering, let videoURL {
                LoopingVideo(url: videoURL).transition(.opacity)
            }
            Image(systemName: "play.fill")
                .font(.allo(.footnote))
                .foregroundStyle(.white)
                .padding(10)
                .background(.black.opacity(0.45), in: .circle)
                .opacity(isHovering ? 0 : 1)
        }
        .onHover { isHovering = $0 }
        .task(id: isHovering) {
            guard isHovering, videoURL == nil else { return }
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled, isHovering else { return }
            let full = try? await app.backend.send(V1.card(card.id))
            withAnimation(.easeOut(duration: 0.2)) { videoURL = SafeURL.sanitize(full?.fileUrl) }
        }
    }
}

struct LoopingVideo: View {
    let url: URL
    @State private var player = AVQueuePlayer()
    @State private var looper: AVPlayerLooper?

    var body: some View {
        PlayerLayer(player: player)
            .onAppear {
                player.isMuted = true
                looper = AVPlayerLooper(player: player, templateItem: AVPlayerItem(url: url))
                player.play()
            }
            .onDisappear {
                player.pause()
                looper = nil
            }
            .accessibilityHidden(true)
    }
}

#if os(macOS)
private struct PlayerLayer: NSViewRepresentable {
    let player: AVPlayer
    func makeNSView(context: Context) -> NSView {
        let view = NSView()
        let layer = AVPlayerLayer(player: player)
        layer.videoGravity = .resizeAspectFill
        view.layer = layer
        view.wantsLayer = true
        return view
    }
    func updateNSView(_ view: NSView, context: Context) {}
}
#else
private struct PlayerLayer: UIViewRepresentable {
    let player: AVPlayer
    final class View: UIView {
        override class var layerClass: AnyClass { AVPlayerLayer.self }
    }
    func makeUIView(context: Context) -> View {
        let view = View()
        (view.layer as? AVPlayerLayer)?.player = player
        (view.layer as? AVPlayerLayer)?.videoGravity = .resizeAspectFill
        return view
    }
    func updateUIView(_ view: View, context: Context) {}
}
#endif

struct WaveformView: View {
    let seed: String
    var progress: Double?

    var body: some View {
        let heights = CardGrid.waveformHeights(seed: seed)
        GeometryReader { proxy in
            let count = Double(heights.count)
            let spacing = max(1, (proxy.size.width - count * 2) / (count - 1))
            HStack(alignment: .center, spacing: spacing) {
                ForEach(Array(heights.enumerated()), id: \.offset) { index, height in
                    Capsule()
                        .fill(progress.map { Double(index) / count < $0 } == true ? AnyShapeStyle(.tint) : AnyShapeStyle(.secondary))
                        .frame(width: 2, height: (height * proxy.size.height * 0.72).rounded())
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .accessibilityHidden(true)
    }
}

struct SkeletonGrid: View {
    let columns: Int
    let columnWidth: Double
    private let heights: [Double] = [180, 90, 140, 220, 72, 160, 110, 200]

    var body: some View {
        HStack(alignment: .top, spacing: CardGrid.gap) {
            ForEach(0..<columns, id: \.self) { column in
                VStack(spacing: CardGrid.gap) {
                    ForEach(0..<4, id: \.self) { row in
                        RoundedRectangle(cornerRadius: CardGrid.tileRadius, style: .continuous)
                            .fill(.fill.tertiary)
                            .frame(width: columnWidth, height: heights[(column * 3 + row) % heights.count])
                    }
                }
            }
        }
        .padding(.horizontal, CardGrid.edge)
        .padding(.top, 8)
        .accessibilityLabel(tr("native.library.loadingCards"))
    }
}

extension Color {
    init?(hex: String) {
        var value = hex.trimmingCharacters(in: .whitespaces)
        if value.hasPrefix("#") { value.removeFirst() }
        if value.count == 3 { value = value.map { "\($0)\($0)" }.joined() }
        guard value.count == 6, let number = UInt32(value, radix: 16) else { return nil }
        self.init(red: Double((number >> 16) & 0xFF) / 255, green: Double((number >> 8) & 0xFF) / 255,
                  blue: Double(number & 0xFF) / 255)
    }
}
