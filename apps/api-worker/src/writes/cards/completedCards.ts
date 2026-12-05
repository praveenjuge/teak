import type { Doc } from "@teak/convex/_generated/dataModel";
import type { DefaultCardDef } from "@teak/convex/shared/onboarding/cards";
import {
  buildInitialProcessingStatus,
  type ProcessingStatus,
  stageCompleted,
} from "@teak/convex/shared/processingStatus";
import { buildColorFacets } from "@teak/convex/shared/utils/colorUtils";
import { storeCardTranscript } from "../../background/processing/textContents";
import type { WriteContext } from "../context";
import { queueCardProcessing } from "../outbox";
import { insertCard, type NewCard } from "./cardWrites";
import { ensureCardUsageShards } from "./usage";

// Convex's `insertCompletedCards` (`card/defaultCards.ts`): finished cards,
// shown complete at once, for a new account's getting-started set
// (src/background/onboarding.ts) and the dev seed packs (src/devSeed).

type CardDoc = Doc<"cards">;

/** Convex's `DevScenarioCardDef`: a card to insert finished. */
export interface CompletedCardDef extends DefaultCardDef {
  aiOcrText?: string;
  completedAt?: number;
  folderIds?: string[];
  pageArchive?: CardDoc["pageArchive"];
  /** Pinned at this place; ignored on an archived card. */
  pinPosition?: number;
  savedAt?: number;
  shuffleKey?: number;
}

const completedProcessingStatus = (now: number): ProcessingStatus => ({
  classify: stageCompleted(now, 1),
  categorize: stageCompleted(now, 1),
  metadata: stageCompleted(now, 1),
  renderables: stageCompleted(now, 1),
});

const withoutUndefined = <T extends object>(value: T): T =>
  Object.fromEntries(
    Object.entries(value).filter(([, field]) => field !== undefined)
  ) as T;

/**
 * Inserts finished cards: processed already (unless `runProcessing`, which
 * queues the card's run), a transcript stored with its card. Answers the new
 * cards' IDs, and those of the document cards whose text is still to read
 * (`extractDocumentText`).
 */
export const insertCompletedCards = (
  ctx: WriteContext,
  defs: readonly CompletedCardDef[],
  /** Count the cards as on Pro, past the free plan's cap. */
  options: { hasPremium?: boolean } = {}
): { documents: string[]; ids: string[] } => {
  ensureCardUsageShards(ctx, options.hasPremium ?? ctx.account.hasPremium);
  const processingStatus = completedProcessingStatus(ctx.now);
  const ids: string[] = [];
  const documents: string[] = [];
  for (const [i, def] of defs.entries()) {
    const timestamp = def.createdAt ?? ctx.now + i * 1000;
    const savedAt = def.savedAt ?? timestamp;
    const { colorHexes, colorHues } = buildColorFacets(def.colors);
    const { aiTranscript } = def;
    const card = withoutUndefined({
      userId: ctx.teakUserId,
      type: def.type,
      content: def.content,
      url: def.url,
      ...(def.sourceUrl
        ? { sourceUrl: def.sourceUrl, sourceTitle: def.sourceTitle }
        : {}),
      shuffleKey: def.shuffleKey,
      tags: def.tags,
      notes: def.notes,
      colors: def.colors,
      colorHexes,
      colorHues,
      aiTags: def.aiTags,
      aiSummary: def.aiSummary,
      ...(def.aiOcrText
        ? { aiOcrText: def.aiOcrText, ocrCheckedAt: timestamp }
        : {}),
      fileKey: def.fileKey,
      fileMetadata: def.fileMetadata,
      thumbnailKey: def.thumbnailKey,
      scrubKey: def.scrubKey,
      isFavorited: def.isFavorited,
      ...(def.folderIds?.length ? { folderIds: def.folderIds } : {}),
      metadata: def.metadata,
      metadataTitle: def.metadataTitle,
      metadataDescription: def.metadataDescription,
      onboarding: def.onboarding,
      ...(def.isArchived
        ? { isArchived: true as const, archivedAt: timestamp }
        : {}),
      ...(def.isDeleted
        ? { isDeleted: true as const, deletedAt: timestamp }
        : {}),
      completedAt: def.completedAt,
      pageArchive: def.pageArchive,
      ...(def.pinPosition !== undefined && !def.isArchived
        ? { pinPosition: def.pinPosition }
        : {}),
      ...(def.runProcessing
        ? {
            processingStatus: buildInitialProcessingStatus({
              now: ctx.now,
              cardType: def.type,
              classificationStatus: stageCompleted(ctx.now, 1),
            }),
            ...(def.type === "link" && { metadataStatus: "pending" as const }),
          }
        : { metadataStatus: "completed" as const, processingStatus }),
      createdAt: timestamp,
      savedAt,
      updatedAt: Math.max(timestamp, savedAt),
    }) as unknown as NewCard;
    const cardId = insertCard(ctx, card, {
      hasPremium: options.hasPremium,
      finish: aiTranscript
        ? (inserted) => storeCardTranscript(ctx, inserted, aiTranscript)
        : undefined,
    });
    if (
      def.type === "document" &&
      def.fileKey &&
      !(def.runProcessing || def.isDeleted)
    ) {
      documents.push(cardId);
    }
    if (def.runProcessing) {
      queueCardProcessing(ctx, cardId);
    }
    ids.push(cardId);
  }
  return { documents, ids };
};
