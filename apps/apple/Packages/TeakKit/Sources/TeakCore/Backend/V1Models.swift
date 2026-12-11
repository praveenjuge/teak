import Foundation

// The app's own models, read from the generated `/v1` models (`V1Wire`). A card of a type this version of the
// app doesn't know is left out of lists, and fails to open on its own.

extension CardType {
    init?(wire: String?) {
        guard let wire, let type = CardType(rawValue: wire) else { return nil }
        self = type
    }

    init?(wire: V1Wire.CardType?) {
        self.init(wire: wire?.rawValue)
    }
}

extension AuthMode {
    init(_ wire: V1Wire.GetAuthConfigAnswer) {
        self.init(primary: wire.primary, signupsDisabled: wire.signupsDisabled, authKitClientId: wire.authKitClientId,
                  minimumAppVersions: MinimumAppVersions(apple: wire.minimumAppVersions.apple))
    }
}

extension V1Wire.GetMeAnswer.Data {
    var currentUser: CurrentUser {
        CurrentUser(id: id, email: email, hasPremium: plan == .pro, cardCount: cardCount ?? 0,
                    canCreateCard: canCreateCard ?? true)
    }
}

extension CardPage {
    init(_ wire: V1Wire.CardsPageResponse) {
        self.init(items: wire.items.compactMap { CardSummary($0) }, nextCursor: wire.pageInfo.nextCursor,
                  similarity: wire.similarity?.rawValue)
    }
}

extension CardSummary {
    init?(_ wire: V1Wire.CardListItem) {
        guard let type = CardType(wire: wire.type) else { return nil }
        let swatches = wire.colors?.map(\.hex)
        self.init(
            id: wire.id, createdAt: wire.createdAt, type: type, title: wire.title, previewText: wire.previewText,
            url: wire.url, fileName: wire.fileName, isFavorited: wire.isFavorited,
            colors: swatches?.isEmpty == false ? swatches : nil, aspectRatio: wire.aspectRatio,
            thumbnailUrl: wire.thumbnailUrl, compactUrl: wire.compactUrl, placeholderUrl: wire.placeholderUrl,
            screenshotUrl: wire.screenshotUrl, linkPreviewImageUrl: wire.linkPreviewImageUrl,
            isArchived: wire.isArchived, completedAt: wire.completedAt, linkCategory: wire.linkCategory,
            linkPrice: wire.linkPrice.map { LinkPrice($0) }, isPinned: wire.isPinned,
            highlightMatch: wire.highlightMatch.map { HighlightMatch($0) })
    }
}

extension HighlightMatch {
    init(_ wire: V1Wire.CardListItem.HighlightMatch) {
        self.init(field: wire.field.rawValue, highlightId: wire.highlightId, text: wire.text,
                  matchStart: Int(wire.matchStart), matchEnd: Int(wire.matchEnd))
    }
}

extension LinkPrice {
    init(_ wire: V1Wire.LinkPrice) {
        self.init(amount: wire.amount, currency: wire.currency)
    }
}

extension ImageExif {
    init(_ wire: V1Wire.ImageExif) {
        self.init(exposureTime: wire.exposureTime, fNumber: wire.fNumber, focalLength: wire.focalLength,
                  iso: wire.iso, latitude: wire.latitude, longitude: wire.longitude, make: wire.make,
                  model: wire.model, takenAtClock: wire.takenAtClock, takenAtOffset: wire.takenAtOffset)
    }
}

extension Card {
    init(_ wire: V1Wire.Card) throws {
        guard let type = CardType(wire: wire.type) else {
            throw TeakError(message: TeakMessages.genericFailure)
        }
        let file = FileMetadata(
            fileSize: wire.fileSize, fileName: wire.fileName, mimeType: wire.mimeType, extension: wire.fileExtension,
            kind: wire.fileKind, language: wire.fileLanguage, duration: wire.fileDuration, width: wire.fileWidth,
            height: wire.fileHeight, preview: wire.filePreview.flatMap { FilePreviewFacts($0) },
            exif: wire.imageExif.map { ImageExif($0) })
        let preview = LinkPreview(
            status: wire.linkPreviewTitle == nil ? nil : "success", title: wire.linkPreviewTitle,
            description: wire.linkPreviewDescription, faviconUrl: wire.linkFaviconUrl, siteName: wire.linkSiteName,
            author: wire.linkAuthor, publisher: wire.linkPublisher, publishedAt: wire.linkPublishedAt)
        let facts = wire.linkFacts?.map { LinkFact(label: $0.label, value: $0.value) }
        let category = LinkCategory(category: wire.linkCategory, facts: facts?.isEmpty == false ? facts : nil,
                                    price: wire.linkPrice.map { LinkPrice($0) })
        let metadata = CardMetadata(linkPreview: preview == LinkPreview() ? nil : preview,
                                    linkCategory: category == LinkCategory() ? nil : category)
        let colors = wire.colors?.map { CardColor(hex: $0.hex, name: $0.name) }
        let media = wire.linkPreviewMedia?.map {
            LinkPreviewMedia(type: $0.type.rawValue, url: $0.url, width: $0.width, height: $0.height,
                             posterUrl: $0.posterUrl)
        }
        self.init(
            id: wire.id, type: type, title: wire.title.isEmpty ? nil : wire.title, content: wire.content,
            url: wire.url, notes: wire.notes, tags: wire.tags, aiTags: wire.aiTags, aiSummary: wire.aiSummary,
            aiTranscript: wire.aiTranscript, metadataTitle: wire.metadataTitle,
            metadataDescription: wire.metadataDescription, isFavorited: wire.isFavorited, isDeleted: wire.isDeleted,
            createdAt: wire.createdAt, updatedAt: wire.updatedAt, colors: colors?.isEmpty == false ? colors : nil,
            fileMetadata: file == FileMetadata() ? nil : file,
            metadata: metadata == CardMetadata() ? nil : metadata, fileUrl: wire.fileUrl, detailUrl: wire.detailUrl,
            thumbnailUrl: wire.thumbnailUrl, compactUrl: wire.compactUrl, placeholderUrl: wire.placeholderUrl,
            screenshotUrl: wire.screenshotUrl, linkPreviewImageUrl: wire.linkPreviewImageUrl,
            linkPreviewMedia: media?.isEmpty == false ? media : nil, isArchived: wire.isArchived,
            completedAt: wire.completedAt, sourceUrl: wire.sourceUrl, sourceTitle: wire.sourceTitle,
            folderIds: wire.folderIds, readingMinutes: wire.article.map { Int($0.readingMinutes.rounded()) })
    }
}

extension FilePreviewFacts {
    /// A file's preview facts, an open object in the contract: only the ones the app shows.
    init?(_ wire: JSONValue) {
        guard case let .object(fields) = wire else { return nil }
        func number(_ key: String) -> Double? {
            if case let .number(value) = fields[key] { value } else { nil }
        }
        let animated: Bool? = if case let .bool(value) = fields["animated"] { value } else { nil }
        self.init(slideCount: number("slideCount"), wordCount: number("wordCount"),
                  archiveFileCount: number("archiveFileCount"), archiveDirectoryCount: number("archiveDirectoryCount"),
                  animated: animated)
    }
}

extension Folder {
    init(_ wire: V1Wire.Folder) {
        self.init(id: wire.id, name: wire.name, color: wire.color?.rawValue, kind: wire.kind == .smart ? .smart : .manual,
                  query: wire.query, activeCardCount: wire.cardCount ?? 0)
    }
}

extension BulkUpdateResult {
    /// The cards an item changed (`status` `success`), and the ones that failed.
    init(_ wire: V1Wire.BulkCardsResponse) {
        let updated = wire.results.compactMap { result -> String? in
            guard case let .object(fields) = result, fields["status"] == "success",
                  case let .string(cardId) = fields["cardId"] else { return nil }
            return cardId
        }
        self.init(updatedIds: updated, failedIds: wire.failedIds)
    }
}

extension FolderMembershipResult {
    init(_ wire: V1Wire.FolderCardsResult) {
        self.init(updatedIds: wire.updatedIds, failedIds: wire.failedIds, folderLimitIds: wire.folderLimitIds)
    }
}

extension CardLinkTarget {
    init(_ wire: V1Wire.ListCardLinkTargetsAnswer.Item) {
        self.init(id: wire.id, missing: wire.missing, title: wire.title, type: CardType(wire: wire.type))
    }
}

extension LinkedCard {
    init?(id: String, title: String?, type: V1Wire.CardType) {
        guard let type = CardType(wire: type) else { return nil }
        self.init(id: id, title: title ?? type.label, type: type)
    }
}

extension TagSummary {
    init(_ wire: V1Wire.GetTagSummaryAnswer.Summary) {
        self.init(items: wire.items.map { Item(name: $0.name, count: Double($0.count)) }, isComplete: wire.isComplete,
                  computedAt: wire.computedAt)
    }
}

extension TagOperation {
    init(_ wire: V1Wire.TagOperation) {
        self.init(id: wire.id, kind: TagOperations.Kind(rawValue: wire.kind.rawValue) ?? .rename, from: wire.from,
                  to: wire.to, status: wire.status.rawValue, total: wire.total, processed: wire.processed,
                  changed: wire.changed, error: wire.error)
    }

    init(_ wire: V1Wire.TagOperationStarted) {
        self.init(id: wire.id, kind: TagOperations.Kind(rawValue: wire.kind.rawValue) ?? .rename, from: wire.from,
                  to: wire.to, status: wire.status.rawValue, total: wire.total, processed: wire.processed,
                  changed: wire.changed, error: wire.error)
    }
}
