import {
  type HighlightSpan,
  spansOverlap,
  unionSpans,
} from "@teak/shared/highlights/anchor";
import {
  cleanHighlightNote,
  HIGHLIGHT_CONTEXT_CHARS,
  type HighlightSource,
  highlightLength,
  MAX_HIGHLIGHT_NOTE_CHARS,
  MAX_HIGHLIGHT_QUOTE_CHARS,
  MAX_HIGHLIGHTS_PER_CARD,
} from "@teak/shared/highlights/constants";
import type { Doc } from "@teak/shared/model";
import { RATE_LIMIT_CONFIG } from "@teak/shared/rateLimits";
import { asc, eq } from "drizzle-orm";
import { cards, highlights } from "../../vault/schema";
import { patchCard } from "../cards/cardWrites";
import { onCardChanged } from "../cards/onCardChanged";
import { refuse, type WriteContext } from "../context";
import {
  isCardRunInFlight,
  queueBackendEvent,
  queueObjectDeletion,
} from "../outbox";
import { spendLimit } from "../rateLimits";

// Highlights (`highlight/highlights.ts`): passages someone marked in a
// link's article, each with an optional note. Every write keeps the card's
// `hasHighlights` and `highlightCount` in step in the same transaction and
// moves its `updatedAt`, so `/v1/cards/changes` reports it. Imported
// highlights wait unanchored until card processing saves the card's article
// and finds them in it (`applyAnchors`, src/workflows/cardProcessing/vault/anchors.ts).

type CardDoc = Doc<"cards">;
export type HighlightDoc = Doc<"highlights">;
type ArticleDoc = Extract<NonNullable<CardDoc["article"]>, { status: "ready" }>;

/** The server's messages; the web app shows its own words for each code. */
export const HIGHLIGHT_ERROR_MESSAGES = {
  ARTICLE_CHANGED:
    "This card's saved article changed while you highlighted. Try again.",
  CARD_NOT_FOUND: "Card not found",
  EMPTY_QUOTE: "Highlight some text",
  HIGHLIGHT_LIMIT: `This card has ${MAX_HIGHLIGHTS_PER_CARD} highlights, the most it can hold`,
  INVALID_OFFSETS: "The highlight's offsets don't match its quote",
  NO_ARTICLE: "This card has no saved article to highlight",
  NOT_FOUND: "Highlight not found",
  NOTE_TOO_LONG: "Notes on highlights can be up to 2,000 characters",
  QUOTE_NOT_FOUND: "The quote isn't in this card's saved article",
  QUOTE_TOO_LONG: "Highlights can be up to 5,000 characters",
  RATE_LIMITED: "Too many changes. Try again in a moment.",
} as const;

const fail = (
  code: string,
  message: string,
  extra: Record<string, unknown> = {}
): never => {
  throw refuse(code, message, extra);
};

/** `loadCardHighlights`: every row of a card's highlights; the cap bounds it. */
const loadCardHighlights = (
  ctx: WriteContext,
  cardId: string
): HighlightDoc[] =>
  ctx.docs.decode<HighlightDoc>(
    highlights,
    ctx.docs
      .select(highlights)
      .where(eq(highlights.cardId, cardId))
      .orderBy(asc(highlights.createdAt), asc(highlights.creationTime))
      .limit(MAX_HIGHLIGHTS_PER_CARD * 2)
      .values()
  );

const isAnchored = (
  row: HighlightDoc
): row is HighlightDoc & { end: number; start: number } =>
  row.unanchored !== true && row.start !== undefined && row.end !== undefined;

/** `assertAccountNotDeleting`. */
const assertAccountNotDeleting = (ctx: WriteContext) => {
  if (ctx.account.deleting) {
    fail(
      "ACCOUNT_DELETION_IN_PROGRESS",
      "Account deletion is already in progress"
    );
  }
};

/** `limitWrites`: the `highlightWrites` bucket, 120 a minute. */
const limitWrites = (ctx: WriteContext) => {
  const allowed = spendLimit(ctx, "highlightWrites", { key: ctx.teakUserId });
  if (!allowed.ok) {
    fail("RATE_LIMITED", HIGHLIGHT_ERROR_MESSAGES.RATE_LIMITED, {
      limit: RATE_LIMIT_CONFIG.highlightWrites.capacity,
      retryAt: ctx.now + allowed.retryAfter,
    });
  }
};

const assertNote = (note: string | undefined) => {
  if (note !== undefined && highlightLength(note) > MAX_HIGHLIGHT_NOTE_CHARS) {
    fail("INVALID_INPUT", HIGHLIGHT_ERROR_MESSAGES.NOTE_TOO_LONG);
  }
};

const assertQuote = (quote: string) => {
  if (!quote.trim()) {
    fail("INVALID_INPUT", HIGHLIGHT_ERROR_MESSAGES.EMPTY_QUOTE);
  }
  if (highlightLength(quote) > MAX_HIGHLIGHT_QUOTE_CHARS) {
    fail("INVALID_INPUT", HIGHLIGHT_ERROR_MESSAGES.QUOTE_TOO_LONG);
  }
};

/**
 * `recordCount`: sets the card's highlight count and flag, and moves its
 * `updatedAt`. A card that gains its first highlight drops a page the
 * extension sent that no run is archiving: its copy is frozen now.
 */
const recordCount = (
  ctx: WriteContext,
  card: CardDoc,
  count: number,
  now: number
) => {
  const dropSnapshot =
    count > 0 &&
    card.pendingPageSnapshotKey !== undefined &&
    card.pageArchive !== undefined &&
    !isCardRunInFlight(ctx, card);
  if (dropSnapshot) {
    queueObjectDeletion(ctx, card.pendingPageSnapshotKey);
  }
  patchCard(ctx, card._id, {
    hasHighlights: count > 0 ? true : undefined,
    highlightCount: count > 0 ? count : undefined,
    ...(dropSnapshot
      ? { pendingPageSnapshotKey: undefined, pendingPageSnapshotAt: undefined }
      : {}),
    updatedAt: now,
  });
};

/** `ownedCard`: the caller's card, or NOT_FOUND. */
export const ownedCard = (ctx: WriteContext, cardId: string): CardDoc => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return fail("NOT_FOUND", HIGHLIGHT_ERROR_MESSAGES.CARD_NOT_FOUND);
  }
  return card;
};

/**
 * `ownedHighlight`: the caller's highlight, or NOT_FOUND, also for an ID
 * that isn't a highlight's.
 */
const ownedHighlight = (
  ctx: WriteContext,
  highlightId: string
): HighlightDoc => {
  const row = ctx.docs.get<HighlightDoc>(highlights, highlightId);
  if (!row) {
    return fail("NOT_FOUND", HIGHLIGHT_ERROR_MESSAGES.NOT_FOUND);
  }
  return row;
};

/** `highlightableArticle`: a live link's ready article, or NO_ARTICLE. */
export const highlightableArticle = (card: CardDoc): ArticleDoc => {
  if (
    card.type !== "link" ||
    card.isDeleted === true ||
    card.article?.status !== "ready"
  ) {
    return fail("NO_ARTICLE", HIGHLIGHT_ERROR_MESSAGES.NO_ARTICLE);
  }
  return card.article;
};

const spanOf = (row: HighlightDoc & { end: number; start: number }) => ({
  start: row.start,
  end: row.end,
  quote: row.quote,
  ...(row.prefix === undefined ? {} : { prefix: row.prefix }),
  ...(row.suffix === undefined ? {} : { suffix: row.suffix }),
});

interface Placement {
  createdAt: number;
  /** The row being placed, when it is one already stored (an anchoring). */
  id?: string;
  note?: string;
  span: HighlightSpan;
}

/**
 * `placeSpan`: places a new highlight among the card's anchored ones, alone
 * or merged with every one it overlaps into one spanning them all. The
 * oldest of a merge keeps its row and the first note, oldest first. Answers
 * the row it ends in, whether a merge happened, and the change in the
 * card's count. An anchoring places a stored row (`placement.id`), whose
 * imported quote may run past the cap (`capQuote: false`).
 */
const placeSpan = (
  ctx: WriteContext,
  {
    articleKey,
    capQuote = true,
    card,
    others,
    placement,
    source,
  }: {
    articleKey: string;
    capQuote?: boolean;
    card: CardDoc;
    others: HighlightDoc[];
    placement: Placement;
    source: HighlightSource;
  }
): { delta: number; id: string; merged: boolean } => {
  const now = ctx.now;
  const anchored = others.filter(isAnchored);
  const group: typeof anchored = [];
  let union = placement.span;
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of anchored) {
      if (!group.includes(row) && spansOverlap(union, row)) {
        group.push(row);
        union = unionSpans(union, spanOf(row));
        grew = true;
      }
    }
  }
  if (capQuote && highlightLength(union.quote) > MAX_HIGHLIGHT_QUOTE_CHARS) {
    fail("INVALID_INPUT", HIGHLIGHT_ERROR_MESSAGES.QUOTE_TOO_LONG);
  }
  if (group.length === 0 && placement.id) {
    ctx.docs.patch(highlights, placement.id, {
      quote: union.quote,
      prefix: union.prefix,
      suffix: union.suffix,
      start: union.start,
      end: union.end,
      articleKey,
      unanchored: undefined,
      updatedAt: now,
    });
    return { delta: 0, id: placement.id, merged: false };
  }
  if (group.length === 0) {
    const id = ctx.docs.insert(highlights, {
      cardId: card._id,
      quote: union.quote,
      ...(union.prefix === undefined ? {} : { prefix: union.prefix }),
      ...(union.suffix === undefined ? {} : { suffix: union.suffix }),
      start: union.start,
      end: union.end,
      ...(articleKey ? { articleKey } : {}),
      ...(placement.note ? { note: placement.note } : {}),
      source,
      createdAt: placement.createdAt,
      updatedAt: now,
    });
    return { delta: 1, id, merged: false };
  }
  const members = [
    ...group.map((row) => ({
      createdAt: row.createdAt,
      id: row._id as string | undefined,
      note: row.note,
    })),
    { createdAt: placement.createdAt, id: placement.id, note: placement.note },
  ].sort((a, b) => a.createdAt - b.createdAt);
  const keeperId = members.find((member) => member.id !== undefined)
    ?.id as string;
  const note = members.find((member) => cleanHighlightNote(member.note))?.note;
  ctx.docs.patch(highlights, keeperId, {
    quote: union.quote,
    prefix: union.prefix,
    suffix: union.suffix,
    start: union.start,
    end: union.end,
    articleKey,
    unanchored: undefined,
    updatedAt: now,
    note,
  });
  let removed = 0;
  for (const member of members) {
    if (member.id && member.id !== keeperId) {
      ctx.docs.delete(highlights, member.id);
      removed += 1;
    }
  }
  return { delta: -removed, id: keeperId, merged: true };
};

export interface CreateHighlightArgs {
  /**
   * The article (`cards.article.textKey`) the offsets were measured in. A
   * card whose article was replaced since refuses them.
   */
  articleKey: string;
  cardId: string;
  end: number;
  note?: string;
  prefix?: string;
  quote: string;
  start: number;
  suffix?: string;
}

export interface CreateHighlightResult {
  created: boolean;
  highlight: HighlightDoc;
  merged: boolean;
}

const highlightRow = (ctx: WriteContext, id: string) =>
  ctx.docs.get<HighlightDoc>(highlights, id) as HighlightDoc;

/**
 * `createHighlightForUser`: highlights `[start, end)` of a card's article
 * for its owner. The same passage again answers the highlight it already
 * has; one that overlaps others merges with them. At most 200 per card.
 */
export const createHighlight = (
  ctx: WriteContext,
  args: CreateHighlightArgs,
  source: "reader" | "api"
): CreateHighlightResult => {
  const userId = ctx.teakUserId;
  const card = ownedCard(ctx, args.cardId);
  const article = highlightableArticle(card);
  if (args.articleKey !== article.textKey) {
    fail("CONFLICT", HIGHLIGHT_ERROR_MESSAGES.ARTICLE_CHANGED);
  }
  assertAccountNotDeleting(ctx);
  assertQuote(args.quote);
  const note = cleanHighlightNote(args.note);
  assertNote(note);
  if (
    !(
      Number.isSafeInteger(args.start) &&
      Number.isSafeInteger(args.end) &&
      args.start >= 0 &&
      args.end > args.start &&
      args.end - args.start === args.quote.length
    )
  ) {
    fail("INVALID_INPUT", HIGHLIGHT_ERROR_MESSAGES.INVALID_OFFSETS);
  }
  limitWrites(ctx);
  const rows = loadCardHighlights(ctx, card._id);
  const same = rows.find(
    (row) => isAnchored(row) && row.start === args.start && row.end === args.end
  );
  if (same) {
    // The passage again: it keeps its note, as a merge keeps the oldest one,
    // and takes the one sent only when it has none.
    if (note === undefined || cleanHighlightNote(same.note) !== undefined) {
      return { created: false, highlight: same, merged: false };
    }
    const now = ctx.now;
    ctx.docs.patch(highlights, same._id, { note, updatedAt: now });
    patchCard(ctx, card._id, { updatedAt: now });
    onCardChanged(ctx, card._id);
    queueBackendEvent(ctx, "highlight_note_saved", userId, {
      cleared: false,
      source,
    });
    return {
      created: false,
      highlight: highlightRow(ctx, same._id),
      merged: false,
    };
  }
  // The context finds the passage again; only the characters next to it
  // count (`anchorContext`), so a longer one from a client isn't stored.
  const span: HighlightSpan = {
    start: args.start,
    end: args.end,
    quote: args.quote,
    ...(args.prefix === undefined
      ? {}
      : { prefix: args.prefix.slice(-HIGHLIGHT_CONTEXT_CHARS) }),
    ...(args.suffix === undefined
      ? {}
      : { suffix: args.suffix.slice(0, HIGHLIGHT_CONTEXT_CHARS) }),
  };
  const overlaps = rows.some(
    (row) => isAnchored(row) && spansOverlap(row, span)
  );
  if (!overlaps && rows.length >= MAX_HIGHLIGHTS_PER_CARD) {
    fail("HIGHLIGHT_LIMIT", HIGHLIGHT_ERROR_MESSAGES.HIGHLIGHT_LIMIT, {
      limit: MAX_HIGHLIGHTS_PER_CARD,
    });
  }
  const now = ctx.now;
  const placed = placeSpan(ctx, {
    articleKey: article.textKey,
    card,
    others: rows,
    placement: { createdAt: now, note, span },
    source,
  });
  recordCount(ctx, card, rows.length + placed.delta, now);
  queueBackendEvent(ctx, "highlight_created", userId, {
    merged: placed.merged,
    source,
  });
  return {
    created: !placed.merged,
    highlight: highlightRow(ctx, placed.id),
    merged: placed.merged,
  };
};

/** `updateHighlightNoteForUser`: sets or (with null) clears the note. */
export const updateHighlightNote = (
  ctx: WriteContext,
  highlightId: string,
  rawNote: string | null,
  source: "reader" | "api"
): HighlightDoc => {
  const row = ownedHighlight(ctx, highlightId);
  assertAccountNotDeleting(ctx);
  const note = cleanHighlightNote(rawNote);
  assertNote(note);
  if (note === row.note) {
    return row;
  }
  limitWrites(ctx);
  const now = ctx.now;
  ctx.docs.patch(highlights, row._id, { note, updatedAt: now });
  if (ctx.docs.get<CardDoc>(cards, row.cardId)) {
    patchCard(ctx, row.cardId, { updatedAt: now });
    // Notes are search text; a note alone moves no field the hook watches.
    onCardChanged(ctx, row.cardId);
  }
  queueBackendEvent(ctx, "highlight_note_saved", ctx.teakUserId, {
    cleared: note === undefined,
    source,
  });
  return highlightRow(ctx, row._id);
};

/**
 * `removeHighlightForUser`: removes a highlight and answers it; a card's
 * last one unfreezes the card.
 */
export const removeHighlight = (
  ctx: WriteContext,
  highlightId: string,
  source: "reader" | "api"
): HighlightDoc => {
  const row = ownedHighlight(ctx, highlightId);
  assertAccountNotDeleting(ctx);
  limitWrites(ctx);
  ctx.docs.delete(highlights, row._id);
  const card = ctx.docs.get<CardDoc>(cards, row.cardId);
  if (card) {
    recordCount(ctx, card, loadCardHighlights(ctx, card._id).length, ctx.now);
  }
  queueBackendEvent(ctx, "highlight_removed", ctx.teakUserId, { source });
  return row;
};

/** An imported highlight found in an article: its row and where it is. */
export type HighlightAnchor = HighlightSpan & { highlightId: string };

/**
 * `pendingSource`: a live card's ready article and the imported highlights
 * still waiting to be found in it, or null with none waiting.
 */
export const pendingAnchors = (ctx: WriteContext, cardId: string) => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  const article = card?.article?.status === "ready" ? card.article : null;
  if (!(card?.hasHighlights && article) || card.isDeleted) {
    return null;
  }
  const pending = loadCardHighlights(ctx, cardId)
    .filter((row) => row.unanchored === true)
    .map((row) => ({ highlightId: row._id, quote: row.quote }));
  return pending.length > 0
    ? {
        imageCount: article.imageKeys.length,
        textKey: article.textKey,
        // `readerTitleOf`: what the reader shows as the title.
        title:
          article.title ??
          card.metadataTitle ??
          card.metadata?.linkPreview?.title ??
          undefined,
        pending,
      }
    : null;
};

/**
 * `applyAnchors`: anchors a card's imported highlights in its article's
 * text: each found one gets its offsets and context (and merges with any
 * it overlaps); the rest stay waiting. Only for the article the anchors
 * were found in.
 */
export const applyAnchors = (
  ctx: WriteContext,
  {
    anchors,
    cardId,
    textKey,
  }: { anchors: HighlightAnchor[]; cardId: string; textKey: string }
): number => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (card?.article?.status !== "ready" || card.article.textKey !== textKey) {
    return 0;
  }
  let rows = loadCardHighlights(ctx, cardId);
  let placedCount = 0;
  for (const { highlightId, ...span } of anchors) {
    const row = rows.find((candidate) => candidate._id === highlightId);
    if (row?.unanchored !== true) {
      continue;
    }
    const placed = placeSpan(ctx, {
      articleKey: textKey,
      capQuote: false,
      card,
      others: rows.filter((candidate) => candidate._id !== row._id),
      placement: {
        createdAt: row.createdAt,
        id: row._id,
        note: row.note,
        span,
      },
      source: row.source,
    });
    placedCount += 1;
    // Only a merge deletes rows; an anchoring changes just its own.
    if (placed.merged) {
      rows = loadCardHighlights(ctx, cardId);
    } else {
      const fresh = ctx.docs.get<HighlightDoc>(highlights, placed.id);
      rows = rows.map((candidate) =>
        candidate._id === placed.id && fresh ? fresh : candidate
      );
    }
  }
  if (placedCount > 0) {
    recordCount(ctx, card, rows.length, ctx.now);
  }
  return placedCount;
};

/**
 * `insertImportedHighlights`: a source's highlights of an imported link,
 * stored unanchored in their order while the card has room; ones too long
 * are skipped. Answers how many were stored.
 */
export const insertImportedHighlights = (
  ctx: WriteContext,
  card: Pick<CardDoc, "_id">,
  imported: Array<{ note?: string; quote: string }>,
  now = ctx.now
): number => {
  const existing = loadCardHighlights(ctx, card._id);
  const room = MAX_HIGHLIGHTS_PER_CARD - existing.length;
  let written = 0;
  for (const highlight of imported) {
    if (written >= room) {
      break;
    }
    const quote = highlight.quote.trim();
    const note = cleanHighlightNote(highlight.note);
    if (
      !quote ||
      highlightLength(quote) > MAX_HIGHLIGHT_QUOTE_CHARS ||
      (note !== undefined && highlightLength(note) > MAX_HIGHLIGHT_NOTE_CHARS)
    ) {
      continue;
    }
    ctx.docs.insert(highlights, {
      cardId: card._id,
      quote,
      ...(note ? { note } : {}),
      unanchored: true,
      source: "import",
      // Imported in their order: one millisecond apart keeps it.
      createdAt: now + written,
      updatedAt: now,
    });
    written += 1;
  }
  if (written > 0) {
    const fresh = ctx.docs.get<CardDoc>(cards, card._id);
    if (fresh) {
      recordCount(ctx, fresh, existing.length + written, now);
    }
    queueBackendEvent(ctx, "highlight_created", ctx.teakUserId, {
      count: written,
      merged: false,
      source: "import",
    });
  }
  return written;
};
