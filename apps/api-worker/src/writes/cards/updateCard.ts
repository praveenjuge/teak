import type { Doc } from "@teak/convex/_generated/dataModel";
import type { CardChangeSource } from "@teak/convex/shared/analytics";
import { parseCardTitle } from "@teak/convex/shared/cardTitle";
import {
  CARD_ERROR_CODES,
  CARD_ERROR_MESSAGES,
} from "@teak/convex/shared/constants";
import {
  MarkdownContentError,
  validateMarkdownContent,
} from "@teak/convex/shared/markdown";
import {
  buildInitialProcessingStatus,
  type ProcessingStatus,
  stagePending,
  withStageStatus,
} from "@teak/convex/shared/processingStatus";
import { normalizeQuoteContent } from "@teak/convex/shared/quoteFormatting";
import { RATE_LIMIT_CONFIG } from "@teak/convex/shared/rateLimits";
import {
  explainInvalidCardTags,
  normalizeTagList,
  tagKey,
} from "@teak/convex/shared/tags";
import {
  buildColorFacets,
  MAX_PALETTE_COLORS,
  normalizeHexColor,
  paletteColorFromHex,
  parsePaletteHex,
} from "@teak/convex/shared/utils/colorUtils";
import { assertSafeExternalUrl } from "@teak/convex/shared/utils/safeUrl";
import { cards } from "../../vault/schema";
import { convexError, refuse, type WriteContext } from "../context";
import {
  queueBackendEvent,
  queueCardProcessing,
  queueObjectDeletion,
} from "../outbox";
import { checkLimit, type LimitResult, spendLimit } from "../rateLimits";
import { deleteArticleTextRow, deleteLinkCheckRows } from "./cardRows";
import { type CardPatch, patchCard } from "./cardWrites";
import {
  ensureCardUsageShards,
  ensureCardUsageShardsForRemoval,
  recordActiveCardCreated,
  recordActiveCardRemoved,
} from "./usage";

// `card/updateCard.ts`: one card edit (`updateCardField`), several fields at
// once (`updateCardFields`, which PATCH /v1/cards and bulk edits use), and
// the moves that change where a card is: Trash, Archive, done, favorite.

type CardDoc = Doc<"cards">;

export const UPDATE_CARD_FIELDS = [
  "content",
  "url",
  "notes",
  "metadataTitle",
  "tags",
  "aiSummary",
  "isFavorited",
  "removeAiTag",
  "addColor",
  "removeColor",
  "delete",
  "restore",
  "archive",
  "unarchive",
  "done",
  "undone",
] as const;

export type UpdateCardField = (typeof UPDATE_CARD_FIELDS)[number];

const EDITABLE_CARD_FIELDS = [
  "content",
  "url",
  "notes",
  "metadataTitle",
  "tags",
  "removeAiTag",
  "addColor",
  "removeColor",
] as const satisfies readonly UpdateCardField[];

type EditableCardField = (typeof EDITABLE_CARD_FIELDS)[number];

const isEditableCardField = (field: string): field is EditableCardField =>
  (EDITABLE_CARD_FIELDS as readonly string[]).includes(field);

export interface CardFieldEdit {
  field: EditableCardField;
  tagToRemove?: string;
  value?: unknown;
}

interface UpdateOptions {
  deferPipelineSchedule?: boolean;
  /** Who archived or deleted the card, for `card_archived`/`card_deleted`. */
  source?: CardChangeSource;
}

interface UpdateResult {
  pipelineDelayMs: number | null;
}

export const HIGHLIGHTED_URL_MESSAGE =
  "Remove this link's highlights before changing its URL";

/** `validateTextCardContent`: a text card's Markdown, checked. */
export const validateTextCardContent = (content: string): string => {
  try {
    return validateMarkdownContent(content);
  } catch (error) {
    if (error instanceof MarkdownContentError) {
      throw refuse(error.code, error.message);
    }
    throw error;
  }
};

/** `normalizeCardTags`: a card's own tags, cleaned and checked. */
export const normalizeCardTags = (
  tags: readonly unknown[],
  previousTags: readonly string[] = []
): string[] | undefined => {
  if (tags.some((tag) => typeof tag !== "string")) {
    throw refuse("INVALID_INPUT", "Tags must be strings");
  }
  const normalized = normalizeTagList(tags as string[]);
  const problem = explainInvalidCardTags(normalized, previousTags);
  if (problem) {
    throw refuse("INVALID_INPUT", problem);
  }
  return normalized.length > 0 ? normalized : undefined;
};

export type ReprocessLimitName = "cardReprocessPerCard" | "cardReprocess";

export const assertReprocessAllowed = (
  ctx: WriteContext,
  name: ReprocessLimitName,
  result: LimitResult,
  messages: Record<ReprocessLimitName, string>
): void => {
  if (result.ok) {
    return;
  }
  throw convexError({
    code: CARD_ERROR_CODES.RATE_LIMITED,
    message: messages[name],
    limit: RATE_LIMIT_CONFIG[name].capacity,
    ...(typeof result.retryAfter === "number"
      ? { retryAt: ctx.now + result.retryAfter }
      : {}),
  });
};

const REPROCESS_LIMIT_MESSAGES: Record<ReprocessLimitName, string> = {
  cardReprocessPerCard: "This card is already queued for reprocessing",
  cardReprocess: CARD_ERROR_MESSAGES.RATE_LIMITED,
};

/**
 * `reserveEditReprocess`: the AI refresh an edit to a card's content or URL
 * queues, with the delay to queue it, `null` when this card's refresh is
 * already queued and will pick the edit up, or `"skipped"` once the account
 * spent its refresh budget (refused instead for a new URL).
 */
const reserveEditReprocess = (
  ctx: WriteContext,
  cardId: string,
  { refuseWhenSpent = false }: { refuseWhenSpent?: boolean } = {}
): number | null | "skipped" => {
  const perCardArgs = { key: cardId, reserve: true } as const;
  const accountArgs = { key: ctx.teakUserId, reserve: true } as const;
  if (!checkLimit(ctx, "cardReprocessPerCard", perCardArgs).ok) {
    return null;
  }
  const account = checkLimit(ctx, "cardReprocess", accountArgs);
  if (!account.ok) {
    if (refuseWhenSpent) {
      assertReprocessAllowed(
        ctx,
        "cardReprocess",
        account,
        REPROCESS_LIMIT_MESSAGES
      );
    }
    return "skipped";
  }
  const perCard = spendLimit(ctx, "cardReprocessPerCard", perCardArgs);
  const reserved = spendLimit(ctx, "cardReprocess", accountArgs);
  return Math.max(perCard.retryAfter ?? 0, reserved.retryAfter ?? 0);
};

interface CardEditState {
  card: CardDoc;
  processingStatus: ProcessingStatus | undefined;
  shouldSchedulePipeline: boolean;
  updateData: Record<string, unknown>;
}

const INVALID_PALETTE_COLOR = {
  code: "INVALID_INPUT",
  message: "A color must be a hex code, such as #FF5500",
};

const assertPaletteEditable = (card: CardDoc) => {
  if (card.type !== "palette") {
    throw refuse(
      "TYPE_MISMATCH",
      "Only palette cards have colors you can change"
    );
  }
  if (card.isDeleted) {
    throw refuse(
      "CONFLICT",
      "Restore this card from Trash before changing its colors"
    );
  }
};

const paletteEditHex = (card: CardDoc, value: unknown): string => {
  assertPaletteEditable(card);
  const hex = typeof value === "string" ? parsePaletteHex(value) : null;
  if (!hex) {
    throw convexError(INVALID_PALETTE_COLOR);
  }
  return hex;
};

const setPaletteColors = (
  state: CardEditState,
  colors: NonNullable<CardDoc["colors"]>
) => {
  const { colorHexes, colorHues } = buildColorFacets(colors);
  state.updateData.colors = colors;
  state.updateData.colorHexes = colorHexes;
  state.updateData.colorHues = colorHues;
};

const assertPaletteSize = (
  before: CardDoc["colors"],
  after: CardDoc["colors"]
) => {
  if (!after?.length) {
    throw refuse("INVALID_INPUT", "A palette needs at least one color");
  }
  if (
    after.length > MAX_PALETTE_COLORS &&
    after.length > (before?.length ?? 0)
  ) {
    throw refuse(
      "INVALID_INPUT",
      `A palette holds up to ${MAX_PALETTE_COLORS} colors`
    );
  }
};

/** `readyArticle`: the card's article, when its text was saved. */
const readyArticle = (card: CardDoc) =>
  card.article?.status === "ready" ? card.article : undefined;

/** `droppedArticleFields`: a new URL's card has no article yet. */
const droppedArticleFields = (card: CardDoc): Record<string, unknown> => {
  if (!card.article) {
    return {};
  }
  const article = readyArticle(card);
  return {
    article: undefined,
    ...(card.documentTextKey === undefined ||
    card.documentTextKey === article?.textKey
      ? {
          documentTextKey: undefined,
          hasExtractedText: undefined,
          extractedTextCharCount: undefined,
        }
      : {}),
  };
};

/** `discardArticleObjects`: the old page's article text and images go. */
const discardArticleObjects = (ctx: WriteContext, card: CardDoc) => {
  const previous = readyArticle(card);
  if (!previous) {
    return;
  }
  deleteArticleTextRow(ctx, card._id);
  queueObjectDeletion(ctx, [previous.textKey, ...previous.imageKeys]);
};

const applyCardFieldEdit = (
  ctx: WriteContext,
  state: CardEditState,
  { field, value, tagToRemove }: CardFieldEdit
): boolean => {
  const card = state.card;
  const pendingMetadata = (cardType: CardDoc["type"]) =>
    state.processingStatus
      ? withStageStatus(state.processingStatus, "metadata", stagePending())
      : buildInitialProcessingStatus({
          now: ctx.now,
          cardType,
          classificationStatus: stagePending(),
        });

  switch (field) {
    case "content": {
      let nextContent =
        typeof value === "string" && card.type !== "text"
          ? value.trim()
          : value;
      if (typeof nextContent === "string" && card.type === "quote") {
        nextContent = normalizeQuoteContent(nextContent).text;
      } else if (typeof nextContent === "string" && card.type === "text") {
        nextContent = validateTextCardContent(nextContent);
      }
      if (nextContent === card.content) {
        return false;
      }
      state.updateData.content = nextContent;
      state.processingStatus = pendingMetadata(card.type);
      if (card.type === "link" && state.processingStatus) {
        state.processingStatus = withStageStatus(
          state.processingStatus,
          "categorize",
          stagePending()
        );
      }
      state.shouldSchedulePipeline = true;
      return true;
    }

    case "url": {
      const nextUrl =
        typeof value === "string" ? assertSafeExternalUrl(value) : value;
      if (nextUrl === card.url) {
        return false;
      }
      if (card.hasHighlights) {
        throw refuse("CONFLICT", HIGHLIGHTED_URL_MESSAGE);
      }
      state.updateData.url = nextUrl;
      const baseStatus = state.processingStatus
        ? withStageStatus(state.processingStatus, "classify", stagePending())
        : buildInitialProcessingStatus({
            now: ctx.now,
            cardType: card.type,
            classificationStatus: stagePending(),
          });
      state.processingStatus = withStageStatus(
        withStageStatus(baseStatus, "metadata", stagePending()),
        "categorize",
        stagePending()
      );
      state.updateData.pageArchive = undefined;
      state.updateData.pendingPageSnapshotKey = undefined;
      state.updateData.pendingPageSnapshotAt = undefined;
      if (card.type === "link") {
        state.processingStatus = withStageStatus(
          state.processingStatus,
          "archive",
          stagePending()
        );
      }
      state.shouldSchedulePipeline = true;

      const nextMetadata = { ...(card.metadata ?? {}) } as Record<
        string,
        unknown
      >;
      if ("linkPreview" in nextMetadata) {
        nextMetadata.linkPreview = undefined;
      }
      if ("linkCategory" in nextMetadata) {
        nextMetadata.linkCategory = undefined;
      }
      state.updateData.metadata =
        Object.keys(nextMetadata).length > 0 ? nextMetadata : undefined;
      state.updateData.metadataStatus = "pending";
      Object.assign(state.updateData, droppedArticleFields(state.card));
      if (card.type === "link") {
        state.processingStatus = withStageStatus(
          state.processingStatus,
          "article",
          stagePending()
        );
      }
      return true;
    }

    case "metadataTitle": {
      const parsed = parseCardTitle(value);
      if (parsed.kind === "invalid") {
        throw refuse("INVALID_INPUT", "Title must be a string or null");
      }
      state.updateData.metadataTitle =
        parsed.kind === "title" ? parsed.title : undefined;
      state.updateData.metadataTitleEdited = true;
      return true;
    }

    case "notes":
      if (value === null) {
        state.updateData.notes = undefined;
      } else {
        state.updateData.notes =
          typeof value === "string" ? value.trim() || undefined : value;
      }
      return true;

    case "tags":
      state.updateData.tags = Array.isArray(value)
        ? normalizeCardTags(value, card.tags)
        : undefined;
      return true;

    case "removeAiTag": {
      const aiTags = card.aiTags;
      if (!(tagToRemove && aiTags)) {
        return false;
      }
      const removedKey = tagKey(tagToRemove);
      const updatedAiTags = aiTags.filter((tag) => tagKey(tag) !== removedKey);
      if (updatedAiTags.length === aiTags.length) {
        return false;
      }
      state.updateData.aiTags =
        updatedAiTags.length > 0 ? updatedAiTags : undefined;
      return true;
    }

    case "addColor": {
      assertPaletteEditable(card);
      const color =
        typeof value === "string" ? paletteColorFromHex(value) : null;
      if (!color) {
        throw convexError(INVALID_PALETTE_COLOR);
      }
      const hex = normalizeHexColor(color.hex);
      const colors = card.colors ?? [];
      if (colors.some((saved) => normalizeHexColor(saved.hex) === hex)) {
        return false;
      }
      setPaletteColors(state, [...colors, color]);
      return true;
    }

    case "removeColor": {
      const hex = paletteEditHex(card, value);
      const colors = card.colors ?? [];
      const kept = colors.filter(
        (color) => normalizeHexColor(color.hex) !== hex
      );
      if (kept.length === colors.length) {
        return false;
      }
      setPaletteColors(state, kept);
      return true;
    }

    default:
      throw new Error(`Unsupported field: ${field satisfies never}`);
  }
};

const assertCanMarkDone = (card: CardDoc) => {
  if (card.isDeleted) {
    throw refuse(
      "CONFLICT",
      "Restore this card from Trash before marking it done"
    );
  }
  if (card.type !== "link") {
    throw refuse("TYPE_MISMATCH", "Only link cards can be marked done");
  }
};

/** `loadOwnedCard`: the caller's card, or NOT_FOUND. */
export const loadOwnedCard = (ctx: WriteContext, cardId: string): CardDoc => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.userId !== ctx.teakUserId) {
    throw refuse("NOT_FOUND", "Card not found");
  }
  return card;
};

/** `updateCardFieldsForUserHandler`: several edits in one write. */
export const updateCardFields = (
  ctx: WriteContext,
  cardId: string,
  edits: CardFieldEdit[],
  options: UpdateOptions = {}
): UpdateResult => {
  const card = loadOwnedCard(ctx, cardId);
  const state: CardEditState = {
    card,
    processingStatus: card.processingStatus as ProcessingStatus | undefined,
    shouldSchedulePipeline: false,
    updateData: {},
  };

  let changed = false;
  for (const edit of edits) {
    if (applyCardFieldEdit(ctx, state, edit)) {
      changed = true;
      state.card = { ...state.card, ...state.updateData } as CardDoc;
    }
  }

  if (!changed) {
    return { pipelineDelayMs: null };
  }
  if ("colors" in state.updateData) {
    assertPaletteSize(card.colors, state.card.colors);
  }

  const reservation = state.shouldSchedulePipeline
    ? reserveEditReprocess(ctx, cardId, {
        refuseWhenSpent: "url" in state.updateData,
      })
    : null;
  if (reservation === "skipped") {
    state.processingStatus = card.processingStatus as
      | ProcessingStatus
      | undefined;
  }
  const pipelineDelayMs = reservation === "skipped" ? null : reservation;

  patchCard(ctx, cardId, {
    ...state.updateData,
    ...(state.processingStatus
      ? { processingStatus: state.processingStatus }
      : {}),
    updatedAt: ctx.now,
  } as CardPatch);
  if ("url" in state.updateData) {
    queueObjectDeletion(ctx, card.pageArchive?.storageKey);
    queueObjectDeletion(ctx, card.pendingPageSnapshotKey);
    deleteLinkCheckRows(ctx, cardId);
    discardArticleObjects(ctx, card);
  }

  if (pipelineDelayMs !== null && !options.deferPipelineSchedule) {
    queueCardProcessing(ctx, cardId, { delayMs: pipelineDelayMs, reset: true });
  }

  return { pipelineDelayMs };
};

/** `updateCardFieldForUserHandler`: one edit or move. */
export const updateCardField = (
  ctx: WriteContext,
  {
    cardId,
    field,
    value,
    tagToRemove,
  }: {
    cardId: string;
    field: UpdateCardField;
    tagToRemove?: string;
    value?: unknown;
  },
  options: UpdateOptions = {}
): UpdateResult => {
  if (isEditableCardField(field)) {
    return updateCardFields(
      ctx,
      cardId,
      [{ field, value, tagToRemove }],
      options
    );
  }

  const card = loadOwnedCard(ctx, cardId);
  const updateData: CardPatch & { updatedAt: number } = { updatedAt: ctx.now };

  switch (field) {
    case "aiSummary":
      updateData.aiSummary =
        typeof value === "string"
          ? value.trim() || undefined
          : (value as string | undefined);
      break;

    case "isFavorited":
      updateData.isFavorited =
        typeof value === "boolean" ? value : !card.isFavorited;
      break;

    case "delete":
      if (card.isDeleted) {
        return { pipelineDelayMs: null };
      }
      updateData.isDeleted = true;
      updateData.deletedAt = ctx.now;
      updateData.pinPosition = undefined;
      break;

    case "restore":
      if (!card.isDeleted) {
        throw new Error("Card is not deleted");
      }
      updateData.isDeleted = undefined;
      updateData.deletedAt = undefined;
      break;

    case "archive":
      if (card.isArchived) {
        return { pipelineDelayMs: null };
      }
      updateData.isArchived = true;
      updateData.archivedAt = ctx.now;
      updateData.pinPosition = undefined;
      break;

    case "unarchive":
      if (!card.isArchived) {
        return { pipelineDelayMs: null };
      }
      updateData.isArchived = undefined;
      updateData.archivedAt = undefined;
      break;

    case "done":
    case "undone":
      assertCanMarkDone(card);
      if ((field === "done") === (card.completedAt !== undefined)) {
        return { pipelineDelayMs: null };
      }
      updateData.completedAt = field === "done" ? ctx.now : undefined;
      break;

    default:
      throw new Error(`Unsupported field: ${field satisfies never}`);
  }

  if (field === "restore") {
    if (ctx.account.deleting) {
      throw refuse(
        "ACCOUNT_DELETION_IN_PROGRESS",
        "Account deletion is already in progress"
      );
    }
    const { hasPremium } = ctx.account;
    ensureCardUsageShards(ctx, hasPremium);
    recordActiveCardCreated(ctx, cardId, { hasPremium });
  } else if (field === "delete") {
    ensureCardUsageShardsForRemoval(ctx);
  }
  patchCard(ctx, cardId, updateData);
  if (field === "delete") {
    recordActiveCardRemoved(ctx, cardId);
  }
  if (field === "archive" || field === "delete") {
    queueBackendEvent(
      ctx,
      field === "archive" ? "card_archived" : "card_deleted",
      ctx.teakUserId,
      { source: options.source ?? "app" }
    );
  }

  return { pipelineDelayMs: null };
};
