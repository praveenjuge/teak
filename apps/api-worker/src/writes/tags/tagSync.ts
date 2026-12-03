import type { Doc } from "@teak/convex/_generated/dataModel";
import { buildCardSearchTags } from "@teak/convex/shared/search/searchText";
import { tagKey } from "@teak/convex/shared/tags";
import { and, asc, eq, lt, lte } from "drizzle-orm";
import {
  cardSearchDocuments,
  cardSearchTagSyncStates,
  cardSearchTags,
  cards,
} from "../../vault/schema";
import type { WriteContext } from "../context";
import {
  addTagCountDelta,
  addTagLabel,
  isCountedTagRow,
  markTagSummaryDirty,
  recordTagCountDeltas,
  type TagCountDeltas,
  type TagLabels,
} from "./tagSummary";

// A card's tag rows (`cardSearchTags`), which tag filters and tag counts read
// (`card/onCardChanged.ts`). A card write restarts the card's tag sync with a
// snapshot of the card; the sync then writes one row per tag in batches,
// prunes the rows of older generations, and records how each tag's count
// moved. On Convex each batch is a scheduled mutation; here batches are the
// write's follow-ups (`ctx.schedule`), so they run before it commits, and a
// batch of a generation a later write replaced stands down, as on Convex.

type CardDoc = Doc<"cards">;
type StateDoc = Doc<"cardSearchTagSyncStates">;
type TagDoc = Doc<"cardSearchTags">;

export const CARD_SEARCH_TAG_SYNC_BATCH_SIZE = 32;

const tagStateOf = (ctx: WriteContext, cardId: string): StateDoc | null => {
  const rows = ctx.docs.decode<StateDoc>(
    cardSearchTagSyncStates,
    ctx.docs
      .select(cardSearchTagSyncStates)
      .where(eq(cardSearchTagSyncStates.cardId, cardId))
      .orderBy(asc(cardSearchTagSyncStates.creationTime))
      .limit(2)
      .values()
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

const tagRowOf = (
  ctx: WriteContext,
  cardId: string,
  tag: string
): TagDoc | null =>
  ctx.docs.decode<TagDoc>(
    cardSearchTags,
    ctx.docs
      .select(cardSearchTags)
      .where(
        and(eq(cardSearchTags.cardId, cardId), eq(cardSearchTags.tag, tag))
      )
      .orderBy(asc(cardSearchTags.creationTime))
      .limit(1)
      .values()
  )[0] ?? null;

/** Each tag key of a card's own tags, with the casing it was first typed in. */
const typedTagLabels = (tags: string[] | undefined) => {
  const labels = new Map<string, string>();
  for (const tag of tags ?? []) {
    const key = tagKey(tag);
    if (key && !labels.has(key)) {
      labels.set(key, tag.trim());
    }
  }
  return labels;
};

interface CardSyncSnapshot {
  aiTags?: string[];
  cardCreatedAt: number;
  cardSavedAt: number;
  isArchived?: true;
  isDeleted?: boolean;
  isFavorited?: boolean;
  tags?: string[];
  type: CardDoc["type"];
  userId: string;
}

const cardSyncSnapshotFromCard = (card: CardDoc): CardSyncSnapshot => ({
  userId: card.userId,
  tags: card.tags,
  aiTags: card.aiTags,
  isDeleted: card.isDeleted,
  type: card.type,
  isFavorited: card.isFavorited,
  isArchived: card.isArchived === true ? true : undefined,
  cardCreatedAt: card.createdAt,
  cardSavedAt: card.savedAt,
});

export type TagSyncSnapshotUpdate =
  | { kind: "record"; card: CardDoc }
  | { kind: "clear" }
  | { kind: "keep" };

const mayChangeTagCounts = (
  previous: StateDoc,
  snapshot: TagSyncSnapshotUpdate
): boolean => {
  if (snapshot.kind === "keep") {
    return true;
  }
  if (previous.pending && previous.tagCountsChanged !== false) {
    return true;
  }
  if (snapshot.kind === "clear" || previous.userId === undefined) {
    return true;
  }
  const { card } = snapshot;
  return (
    previous.userId !== card.userId ||
    (previous.isDeleted === true) !== (card.isDeleted === true) ||
    (previous.isArchived === true) !== (card.isArchived === true) ||
    JSON.stringify(buildCardSearchTags(previous)) !==
      JSON.stringify(buildCardSearchTags(card))
  );
};

/** `scheduleCardSearchTagSync`: runs a batch as one of the write's follow-ups. */
const scheduleCardSearchTagSync = (
  ctx: WriteContext,
  cardId: string,
  userId?: string,
  generation?: number
) => {
  ctx.schedule(() => {
    syncCardSearchTagsBatch(ctx, cardId, userId, generation);
  });
};

/** `restartCardSearchTagSync`: a new generation of the card's tag sync. */
export const restartCardSearchTagSync = (
  ctx: WriteContext,
  cardId: string,
  sourceUpdatedAt?: number,
  userId?: string,
  snapshotUpdate: TagSyncSnapshotUpdate = { kind: "keep" }
) => {
  let snapshot: Partial<CardSyncSnapshot> = {};
  if (snapshotUpdate.kind === "clear") {
    snapshot = {
      userId,
      tags: undefined,
      aiTags: undefined,
      isDeleted: undefined,
      type: undefined,
      isFavorited: undefined,
      isArchived: undefined,
      cardCreatedAt: undefined,
      cardSavedAt: undefined,
    };
  } else if (snapshotUpdate.kind === "record") {
    snapshot = cardSyncSnapshotFromCard(snapshotUpdate.card);
  }
  const existingState = tagStateOf(ctx, cardId);
  if (existingState) {
    const generation = existingState.generation + 1;
    const keepsTagRows =
      snapshotUpdate.kind === "record" &&
      existingState.userId !== undefined &&
      existingState.userId === snapshotUpdate.card.userId &&
      JSON.stringify(buildCardSearchTags(existingState)) ===
        JSON.stringify(buildCardSearchTags(snapshotUpdate.card));
    ctx.docs.patch(cardSearchTagSyncStates, existingState._id, {
      generation,
      offset: 0,
      pending: true,
      phase: "tags",
      sourceUpdatedAt,
      ...snapshot,
      tagCountsChanged: mayChangeTagCounts(existingState, snapshotUpdate),
      tagGeneration: keepsTagRows ? existingState.tagGeneration : generation,
    });
    scheduleCardSearchTagSync(ctx, cardId, userId, generation);
  } else {
    ctx.docs.insert(cardSearchTagSyncStates, {
      cardId,
      generation: 1,
      offset: 0,
      pending: true,
      phase: "tags",
      sourceUpdatedAt,
      ...snapshot,
      tagGeneration: 1,
    });
    scheduleCardSearchTagSync(ctx, cardId, userId, 1);
  }
};

/**
 * `recordTagCasingChanges`: an edit that only re-cases a card's tags runs no
 * new sync. The casing goes onto the rows in place and, for active rows, to
 * the tag counts; a sync still pending starts over on the card as it is now.
 */
export const recordTagCasingChanges = (
  ctx: WriteContext,
  cardId: string,
  previousCard: Pick<CardDoc, "tags">,
  card: CardDoc
) => {
  const before = typedTagLabels(previousCard.tags);
  const changed = [...typedTagLabels(card.tags)].filter(
    ([tag, label]) => before.get(tag) !== label
  );
  if (changed.length === 0) {
    return;
  }
  const labels: TagLabels = new Map();
  let relabeled = false;
  for (const [tag, label] of changed) {
    const row = tagRowOf(ctx, cardId, tag);
    if (!row) {
      continue;
    }
    if (row.label !== label) {
      ctx.docs.patch(cardSearchTags, row._id, { label });
      relabeled = true;
    }
    if (isCountedTagRow(row)) {
      addTagLabel(labels, card.userId, tag, { label, at: card.updatedAt });
    }
  }
  const tagState = tagStateOf(ctx, cardId);
  if (tagState?.pending && tagState.userId === card.userId) {
    restartCardSearchTagSync(ctx, cardId, card.updatedAt, card.userId, {
      kind: "record",
      card,
    });
  }
  if (labels.size > 0) {
    recordTagCountDeltas(ctx, new Map(), labels);
  }
  if (labels.size > 0 || relabeled) {
    markTagSummaryDirty(ctx);
  }
};

/**
 * The tag-sync half of `onCardChanged`: restarts the sync when the card's
 * tags, owner, type, flags or dates moved, or relabels rows in place when
 * only casing did.
 */
export const syncCardTagsAfterChange = (
  ctx: WriteContext,
  cardId: string,
  card: CardDoc,
  existingSearchRow: boolean,
  previousCard: CardDoc | undefined
) => {
  const currentTags = JSON.stringify(buildCardSearchTags(card));
  if (
    previousCard &&
    previousCard.userId === card.userId &&
    currentTags === JSON.stringify(buildCardSearchTags(previousCard))
  ) {
    recordTagCasingChanges(ctx, cardId, previousCard, card);
  }
  if (
    existingSearchRow &&
    previousCard &&
    previousCard.userId === card.userId &&
    previousCard.type === card.type &&
    (previousCard.isDeleted === true) === (card.isDeleted === true) &&
    (previousCard.isFavorited === true) === (card.isFavorited === true) &&
    (previousCard.isArchived === true) === (card.isArchived === true) &&
    previousCard.createdAt === card.createdAt &&
    previousCard.savedAt === card.savedAt &&
    currentTags === JSON.stringify(buildCardSearchTags(previousCard))
  ) {
    return;
  }
  const tagState = tagStateOf(ctx, cardId);
  const tagsChanged =
    !tagState ||
    tagState.userId !== card.userId ||
    tagState.type !== card.type ||
    (tagState.isDeleted === true) !== (card.isDeleted === true) ||
    (tagState.isFavorited === true) !== (card.isFavorited === true) ||
    (tagState.isArchived === true) !== (card.isArchived === true) ||
    tagState.cardCreatedAt !== card.createdAt ||
    (tagState.cardSavedAt ?? tagState.cardCreatedAt) !== card.savedAt ||
    JSON.stringify(buildCardSearchTags(tagState)) !== currentTags;
  if (tagsChanged) {
    restartCardSearchTagSync(ctx, cardId, card.updatedAt, card.userId, {
      kind: "record",
      card,
    });
  }
};

interface CardSyncSource {
  aiTags?: string[];
  createdAt: number;
  isArchived?: true;
  isDeleted?: boolean;
  isFavorited?: boolean;
  savedAt?: number;
  tags?: string[];
  type: CardDoc["type"];
  updatedAt: number;
  userId: string;
}

const cardSyncSourceFromState = (state: StateDoc): CardSyncSource | null => {
  if (
    state.cardCreatedAt === undefined ||
    state.type === undefined ||
    state.userId === undefined ||
    state.sourceUpdatedAt === undefined
  ) {
    return null;
  }
  return {
    userId: state.userId,
    tags: state.tags,
    aiTags: state.aiTags,
    isDeleted: state.isDeleted,
    type: state.type,
    isFavorited: state.isFavorited,
    isArchived: state.isArchived,
    createdAt: state.cardCreatedAt,
    savedAt: state.cardSavedAt ?? state.cardCreatedAt,
    updatedAt: state.sourceUpdatedAt,
  };
};

const TAG_ROW_SYNCED_FIELDS = [
  "userId",
  "isDeleted",
  "type",
  "isFavorited",
  "isArchived",
  "cardCreatedAt",
  "cardSavedAt",
  "sourceUpdatedAt",
  "syncGeneration",
] as const;

const writeCardSearchTag = (
  ctx: WriteContext,
  cardId: string,
  card: CardSyncSource,
  tag: string,
  label: string | undefined,
  {
    countDeltas,
    tagGeneration,
    tagLabels,
  }: {
    countDeltas: TagCountDeltas;
    tagGeneration: number;
    tagLabels: TagLabels;
  }
): number => {
  const existingTag = tagRowOf(ctx, cardId, tag);
  const tagValue = {
    cardId,
    userId: card.userId,
    tag,
    isDeleted: card.isDeleted === true ? (true as const) : undefined,
    type: card.type,
    isFavorited: card.isFavorited === true ? (true as const) : undefined,
    isArchived: card.isArchived === true ? (true as const) : undefined,
    cardCreatedAt: card.createdAt,
    cardSavedAt: card.savedAt ?? card.createdAt,
    sourceUpdatedAt: card.updatedAt,
    syncGeneration: tagGeneration,
  };
  const isCounted = isCountedTagRow(tagValue) ? (true as const) : undefined;
  const relabels = label !== undefined && label !== existingTag?.label;
  if (
    label !== undefined &&
    isCounted &&
    (relabels || !existingTag?.isCounted)
  ) {
    addTagLabel(tagLabels, tagValue.userId, tag, {
      label,
      at: card.updatedAt,
    });
  }
  if (!existingTag) {
    ctx.docs.insert(cardSearchTags, { ...tagValue, isCounted, label });
    if (isCounted) {
      addTagCountDelta(countDeltas, tagValue.userId, tag, 1);
    }
    return 1;
  }
  const changes: Record<string, unknown> = {};
  for (const field of TAG_ROW_SYNCED_FIELDS) {
    if (existingTag[field] !== tagValue[field]) {
      changes[field] = tagValue[field];
    }
  }
  if (existingTag.isCounted !== isCounted) {
    changes.isCounted = isCounted;
  }
  if (relabels) {
    changes.label = label;
  }
  if (Object.keys(changes).length === 0) {
    return 0;
  }
  ctx.docs.patch(cardSearchTags, existingTag._id, changes);
  if (existingTag.isCounted) {
    addTagCountDelta(countDeltas, existingTag.userId, tag, -1);
  }
  if (isCounted) {
    addTagCountDelta(countDeltas, tagValue.userId, tag, 1);
  }
  return 1;
};

/** `syncCardSearchTagsBatchHandler`: one batch of a card's tag sync. */
export const syncCardSearchTagsBatch = (
  ctx: WriteContext,
  cardId: string,
  userId?: string,
  generation?: number
) => {
  let state = tagStateOf(ctx, cardId);
  if (generation !== undefined && (!state || state.generation !== generation)) {
    return;
  }

  let card: CardSyncSource | null = state
    ? cardSyncSourceFromState(state)
    : null;
  if (!card) {
    card = ctx.docs.get<CardDoc>(cards, cardId);
  }

  let ownerId = card?.userId ?? state?.userId;
  if (!ownerId) {
    ownerId = ctx.docs.decode<Doc<"cardSearchDocuments">>(
      cardSearchDocuments,
      ctx.docs
        .select(cardSearchDocuments)
        .where(eq(cardSearchDocuments.cardId, cardId))
        .limit(1)
        .values()
    )[0]?.userId;
  }
  if (!ownerId) {
    ownerId = ctx.docs.decode<TagDoc>(
      cardSearchTags,
      ctx.docs
        .select(cardSearchTags)
        .where(eq(cardSearchTags.cardId, cardId))
        .orderBy(asc(cardSearchTags.tag), asc(cardSearchTags.creationTime))
        .limit(1)
        .values()
    )[0]?.userId;
  }
  ownerId = ownerId ?? userId;
  if (ownerId !== undefined && ctx.account.deleting) {
    return;
  }

  if (!state) {
    const stateId = ctx.docs.insert(cardSearchTagSyncStates, {
      cardId,
      generation: 1,
      offset: 0,
      pending: true,
      phase: "tags",
      sourceUpdatedAt: card?.updatedAt,
      ...(card
        ? {
            userId: card.userId,
            tags: card.tags,
            aiTags: card.aiTags,
            isDeleted: card.isDeleted,
            type: card.type,
            isFavorited: card.isFavorited,
            isArchived: card.isArchived === true ? true : undefined,
            cardCreatedAt: card.createdAt,
            cardSavedAt: card.savedAt,
          }
        : {}),
      tagGeneration: 1,
    });
    state = ctx.docs.get<StateDoc>(cardSearchTagSyncStates, stateId);
  }
  if (!state) {
    throw new Error("Failed to initialize card search tag synchronization");
  }
  if (state.phase === "complete") {
    return;
  }

  const chainGeneration = generation ?? state.generation;
  const { tagGeneration } = state;
  const chainState = state;
  const stateId = state._id;
  const countDeltas: TagCountDeltas = new Map();
  const tagLabels: TagLabels = new Map();
  let budget = CARD_SEARCH_TAG_SYNC_BATCH_SIZE;
  let { offset, phase } = state;

  const continueLater = () => {
    ctx.docs.patch(cardSearchTagSyncStates, stateId, { offset, phase });
    recordTagCountDeltas(ctx, countDeltas, tagLabels);
    scheduleCardSearchTagSync(ctx, cardId, ownerId, chainGeneration);
  };

  while (phase === "tags" || phase === "aiTags") {
    if (!card) {
      phase = "pruneOld";
      offset = 0;
      break;
    }
    if (budget === 0) {
      continueLater();
      return;
    }
    const source = phase === "tags" ? (card.tags ?? []) : (card.aiTags ?? []);
    const sourceSlice = source.slice(offset, offset + budget);
    const labels = new Map<string, string | undefined>();
    for (const sourceTag of sourceSlice) {
      const tag = tagKey(sourceTag);
      if (tag && !labels.has(tag)) {
        labels.set(tag, phase === "tags" ? sourceTag.trim() : undefined);
      }
    }
    for (const [tag, label] of labels) {
      writeCardSearchTag(ctx, cardId, card, tag, label, {
        countDeltas,
        tagGeneration,
        tagLabels,
      });
    }
    budget -= sourceSlice.length;
    offset += sourceSlice.length;
    if (offset >= source.length) {
      phase = phase === "tags" ? "aiTags" : "pruneOld";
      offset = 0;
    }
  }

  if (budget === 0) {
    continueLater();
    return;
  }
  const oldTags = ctx.docs.decode<TagDoc>(
    cardSearchTags,
    ctx.docs
      .select(cardSearchTags)
      .where(
        and(
          eq(cardSearchTags.cardId, cardId),
          card
            ? lt(cardSearchTags.syncGeneration, tagGeneration)
            : lte(cardSearchTags.syncGeneration, chainState.generation)
        )
      )
      .orderBy(
        asc(cardSearchTags.syncGeneration),
        asc(cardSearchTags.creationTime)
      )
      .limit(budget)
      .values()
  );
  for (const tagDocument of oldTags) {
    ctx.docs.delete(cardSearchTags, tagDocument._id);
    if (tagDocument.isCounted) {
      addTagCountDelta(countDeltas, tagDocument.userId, tagDocument.tag, -1);
    }
  }
  if (oldTags.length === budget) {
    continueLater();
    return;
  }
  if (card) {
    ctx.docs.patch(cardSearchTagSyncStates, stateId, {
      offset: 0,
      pending: false,
      phase: "complete",
    });
  } else {
    ctx.docs.delete(cardSearchTagSyncStates, stateId);
  }
  recordTagCountDeltas(ctx, countDeltas, tagLabels);
  if (ownerId && state.tagCountsChanged !== false && !ctx.account.closed) {
    markTagSummaryDirty(ctx);
  }
};
