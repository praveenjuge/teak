import Combine
import Foundation
import TeakCore

/// Keeps the cards read last, so one opened again, or that the pointer rested on, opens as it was while it's read again.
@MainActor
final class CardReads {
    /// How long the pointer rests on a card before the card is read.
    private static let hoverDelay = Duration.milliseconds(80)
    private static let kept = 20

    private let backend: TeakBackend
    private let spotlight: SpotlightIndexer
    /// The cards read last, latest last, and the data version they were read at.
    private var recent: [(card: Card, version: Int)] = []
    private var hovering: Task<Void, Never>?

    init(backend: TeakBackend, spotlight: SpotlightIndexer) {
        self.backend = backend
        self.spotlight = spotlight
    }

    func hover(_ id: String, _ isOver: Bool) {
        hovering?.cancel()
        guard isOver, known(id) == nil else { return }
        hovering = Task { [backend] in
            try? await Task.sleep(for: Self.hoverDelay)
            guard !Task.isCancelled else { return }
            let version = backend.dataVersion
            if let card = try? await backend.send(V1.card(id)) { remember(card, readAt: version) }
        }
    }

    func reset() {
        hovering?.cancel()
        recent = []
    }

    /// The model for a card's page.
    func model(_ id: String) -> CardDetailModel {
        let model = CardDetailModel(id: id, backend: backend, spotlight: spotlight, reportsOpen: true, known: known(id))
        model.onRead = { [weak self, backend] in self?.remember($0, readAt: backend.dataVersion) }
        return model
    }

    /// The card as last read, unless a write since then may have changed it.
    private func known(_ id: String) -> Card? {
        recent.last { $0.card.id == id && $0.version == backend.dataVersion }?.card
    }

    private func remember(_ card: Card, readAt version: Int) {
        recent.removeAll { $0.card.id == card.id }
        recent = (recent + [(card, version)]).suffix(Self.kept)
    }
}

/// Keeps a card page's model from before its first frame; `@State` would make one each time the view is made.
@MainActor
final class OpenCard: ObservableObject {
    let model: CardDetailModel
    init(_ id: String) { model = AppServices.shared.cards.model(id) }
}
