import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx } from "../_generated/server";
import { assertAccountNotDeleting } from "../accountDeletion/gate";
import { insertFolder } from "../folder/folders";
import { type FolderColor, folderNameKey } from "../shared/folders";
import {
  type DefaultCardDef,
  finishOnboardingCard,
  ONBOARDING_CARDS,
  ONBOARDING_FOLDER,
  ONBOARDING_SMART_FOLDER,
  ONBOARDING_TAG,
  type OnboardingStored,
} from "../shared/onboarding/cards";
import {
  buildInitialProcessingStatus,
  type ProcessingStatus,
  stageCompleted,
} from "../shared/processingStatus";
import { parseSearchQuery } from "../shared/search/qualifiers";
import { buildColorFacets } from "../shared/utils/colorUtils";
import { isCoreWorkerConfigured } from "../storage/coreWorkerClient";
import { buildR2UserPrefix } from "../storage/r2";
import {
  getOrInitializeCardUsage,
  initializeCardUsageShards,
} from "./cardUsage";
import { insertCard } from "./cardWrites";
import { queueCardProcessing } from "./processingRuns";
import { storeCardTranscript } from "./textContents";

const buildCompletedProcessingStatus = (now: number): ProcessingStatus => ({
  classify: stageCompleted(now, 1),
  categorize: stageCompleted(now, 1),
  metadata: stageCompleted(now, 1),
  renderables: stageCompleted(now, 1),
});

export interface DevScenarioCardDef extends DefaultCardDef {
  aiOcrText?: string;
  completedAt?: number;
  folderIds?: Id<"folders">[];
  pageArchive?: Doc<"cards">["pageArchive"];
  /** Pinned at this place; ignored on an archived card. */
  pinPosition?: number;
  savedAt?: number;
  shuffleKey?: number;
}

/**
 * Inserts finished cards: processed already (unless `runProcessing`), so they
 * show complete at once. Onboarding and the dev seed packs use it.
 */
export const insertCompletedCards = async (
  ctx: MutationCtx,
  userId: string,
  cards: readonly DevScenarioCardDef[],
  /** Count the cards as on Pro, past the free plan's cap. */
  options: { hasPremium?: boolean } = {}
): Promise<Id<"cards">[]> => {
  const ids: Id<"cards">[] = [];
  await initializeCardUsageShards(
    ctx,
    await getOrInitializeCardUsage(ctx, userId)
  );
  const now = Date.now();
  const processingStatus = buildCompletedProcessingStatus(now);
  for (const [i, cardDef] of cards.entries()) {
    const timestamp = cardDef.createdAt ?? now + i * 1000;
    const savedAt = cardDef.savedAt ?? timestamp;
    const { colorHexes, colorHues } = buildColorFacets(cardDef.colors);
    const { aiTranscript } = cardDef;
    const cardId = await insertCard(
      ctx,
      {
        userId,
        type: cardDef.type,
        content: cardDef.content,
        url: cardDef.url,
        ...(cardDef.sourceUrl
          ? { sourceUrl: cardDef.sourceUrl, sourceTitle: cardDef.sourceTitle }
          : {}),
        shuffleKey: cardDef.shuffleKey,
        tags: cardDef.tags,
        notes: cardDef.notes,
        colors: cardDef.colors,
        colorHexes,
        colorHues,
        aiTags: cardDef.aiTags,
        aiSummary: cardDef.aiSummary,
        ...(cardDef.aiOcrText
          ? { aiOcrText: cardDef.aiOcrText, ocrCheckedAt: timestamp }
          : {}),
        fileKey: cardDef.fileKey,
        fileMetadata: cardDef.fileMetadata,
        thumbnailKey: cardDef.thumbnailKey,
        scrubKey: cardDef.scrubKey,
        isFavorited: cardDef.isFavorited,
        ...(cardDef.folderIds?.length ? { folderIds: cardDef.folderIds } : {}),
        metadata: cardDef.metadata,
        metadataTitle: cardDef.metadataTitle,
        metadataDescription: cardDef.metadataDescription,
        ...(cardDef.onboarding ? { onboarding: cardDef.onboarding } : {}),
        ...(cardDef.isArchived
          ? { isArchived: true as const, archivedAt: timestamp }
          : {}),
        ...(cardDef.isDeleted
          ? { isDeleted: true as const, deletedAt: timestamp }
          : {}),
        ...(cardDef.completedAt === undefined
          ? {}
          : { completedAt: cardDef.completedAt }),
        ...(cardDef.pageArchive ? { pageArchive: cardDef.pageArchive } : {}),
        ...(cardDef.pinPosition !== undefined && !cardDef.isArchived
          ? { pinPosition: cardDef.pinPosition }
          : {}),
        ...(cardDef.runProcessing
          ? {
              processingStatus: buildInitialProcessingStatus({
                now,
                cardType: cardDef.type,
                classificationStatus: stageCompleted(now, 1),
              }),
              ...(cardDef.type === "link" && {
                metadataStatus: "pending" as const,
              }),
            }
          : { metadataStatus: "completed" as const, processingStatus }),
        createdAt: timestamp,
        savedAt,
        updatedAt: Math.max(timestamp, savedAt),
      },
      {
        hasPremium: options.hasPremium,
        finish: aiTranscript
          ? (card) => storeCardTranscript(ctx, card, aiTranscript)
          : undefined,
      }
    );
    if (
      cardDef.type === "document" &&
      cardDef.fileKey &&
      !(cardDef.runProcessing || cardDef.isDeleted)
    ) {
      await ctx.scheduler.runAfter(
        0,
        internal.card.extractDocumentText.extractDocumentText,
        { cardId }
      );
    }
    if (cardDef.runProcessing) {
      await queueCardProcessing(ctx, cardId);
    }
    ids.push(cardId);
  }
  return ids;
};

const ensureFolder = async (
  ctx: MutationCtx,
  userId: string,
  folder: { color: FolderColor; name: string; query?: string },
  now: number
): Promise<Id<"folders"> | null> => {
  const existing = await ctx.db
    .query("folders")
    .withIndex("by_userId_and_nameKey", (q) =>
      q.eq("userId", userId).eq("nameKey", folderNameKey(folder.name))
    )
    .unique();
  if (existing) {
    return existing.kind === "manual" && existing.deletingAt === undefined
      ? existing._id
      : null;
  }
  return await insertFolder(
    ctx,
    userId,
    folder.name,
    folder.color,
    now,
    folder.query === undefined
      ? undefined
      : parseSearchQuery(folder.query).canonical
  );
};

export const startVaultSetup = async (ctx: MutationCtx, userId: string) => {
  await ctx.db.insert("vaultSetups", { userId, startedAt: Date.now() });
};

const vaultSetupsOf = (ctx: MutationCtx, userId: string) =>
  ctx.db
    .query("vaultSetups")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .take(10);

const claimVaultSetup = async (
  ctx: MutationCtx,
  userId: string
): Promise<boolean> => {
  const rows = await vaultSetupsOf(ctx, userId);
  for (const row of rows) {
    await ctx.db.delete("vaultSetups", row._id);
  }
  return rows.length > 0;
};

export const ONBOARDING_BACKSTOP_MS = 5 * 60 * 1000;

const hasOnboardingCards = async (ctx: MutationCtx, userId: string) => {
  const cards = await ctx.db
    .query("cards")
    .withIndex("by_created", (q) => q.eq("userId", userId))
    .take(50);
  return cards.some((card) => card.onboarding !== undefined);
};

const insertOnboardingCardSet = async (
  ctx: MutationCtx,
  userId: string,
  createdAt: number,
  stored: OnboardingStored[]
) => {
  if (await hasOnboardingCards(ctx, userId)) {
    return 0;
  }
  const prefix = `${buildR2UserPrefix(userId)}/`;
  for (const entry of stored) {
    if (Object.values(entry.keys).some((key) => !key?.startsWith(prefix))) {
      throw new Error("Onboarding file key does not belong to the user");
    }
  }
  const now = Date.now();
  const folderId = await ensureFolder(ctx, userId, ONBOARDING_FOLDER, now);
  await ensureFolder(ctx, userId, ONBOARDING_SMART_FOLDER, now + 1);
  const byCard = new Map(stored.map((entry) => [entry.onboarding, entry]));
  const cards: DefaultCardDef[] = [];
  for (const [index, def] of ONBOARDING_CARDS.entries()) {
    const card = finishOnboardingCard(def, byCard.get(def.onboarding), now);
    if (card) {
      cards.push({
        ...card,
        createdAt: createdAt - index * 1000,
        tags: [ONBOARDING_TAG],
        ...(folderId ? { folderIds: [folderId] } : {}),
      });
    }
  }
  await insertCompletedCards(ctx, userId, cards);
  return cards.length;
};

export const createDefaultCardsForUser = internalMutation({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    await assertAccountNotDeleting(ctx, userId);
    const usage = await getOrInitializeCardUsage(ctx, userId);
    await initializeCardUsageShards(ctx, usage);
    const existingCard = await ctx.db
      .query("cards")
      .withIndex("by_user_deleted_saved", (q) =>
        q.eq("userId", userId).eq("isDeleted", undefined)
      )
      .first();

    if (existingCard) {
      await claimVaultSetup(ctx, userId);
      return { created: false, reason: "cards_exist" as const };
    }

    const createdAt = Date.now();
    if (isCoreWorkerConfigured()) {
      if ((await vaultSetupsOf(ctx, userId)).length === 0) {
        await startVaultSetup(ctx, userId);
      }
      await ctx.scheduler.runAfter(
        0,
        internal.card.onboardingFiles.addOnboardingCards,
        { userId, createdAt }
      );
      // Scheduled actions run at most once. If this one never inserts, the
      // backstop still gives the account the cards that need no files.
      await ctx.scheduler.runAfter(
        ONBOARDING_BACKSTOP_MS,
        internal.card.defaultCards.insertOnboardingCards,
        { userId, createdAt, stored: [] }
      );
      return { created: true, deferred: true as const };
    }
    await claimVaultSetup(ctx, userId);
    const count = await insertOnboardingCardSet(ctx, userId, createdAt, []);
    return { created: true, count };
  },
});

const onboardingSlotValidator = v.optional(v.string());

export const insertOnboardingCards = internalMutation({
  args: {
    createdAt: v.number(),
    stored: v.array(
      v.object({
        fileSize: v.optional(v.number()),
        keys: v.object({
          file: onboardingSlotValidator,
          linkImage: onboardingSlotValidator,
          screenshot: onboardingSlotValidator,
          scrub: onboardingSlotValidator,
          thumbnail: onboardingSlotValidator,
        }),
        onboarding: v.string(),
      })
    ),
    userId: v.string(),
  },
  returns: v.number(),
  handler: async (ctx, { createdAt, stored, userId }) => {
    await assertAccountNotDeleting(ctx, userId);
    if (!(await claimVaultSetup(ctx, userId))) {
      return 0;
    }
    return await insertOnboardingCardSet(ctx, userId, createdAt, stored);
  },
});
