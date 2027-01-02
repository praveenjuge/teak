import { cutText } from "@teak/shared/text/cutText";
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
  NOTE_TOO_LONG_MESSAGE,
  QUOTE_TOO_LONG_MESSAGE,
} from "@teak/shared/highlights/constants";
import { RATE_LIMIT_CONFIG } from "@teak/shared/service/rateLimits";
import { Effect } from "effect";
import { patchCard } from "../cards/cardWrites";
import { onCardChanged } from "../cards/onCardChanged";
import type { Doc } from "../documents/model";
import type { ReadError } from "../reads/appApi";
import { cards, highlights } from "../vault/schema";
import { refuse, type WriteContext } from "../writes/context";
import {
  isCardRunInFlight,
  queueBackendEvent,
  queueObjectDeletion,
} from "../writes/outbox";
import { spendLimit } from "../writes/rateLimits";

type CardDoc = Doc<"cards">;
export type HighlightDoc = Doc<"highlights">;
type ArticleDoc = Extract<NonNullable<CardDoc["article"]>, { status: "ready" }>;

export const HIGHLIGHT_ERROR_MESSAGES = {
  ARTICLE_CHANGED:
    "This card's saved article changed while you highlighted. Try again.",
  CARD_NOT_FOUND: "Card not found",
  EMPTY_QUOTE: "Highlight some text",
  HIGHLIGHT_LIMIT: `This card has ${MAX_HIGHLIGHTS_PER_CARD} highlights, the most it can hold`,
  INVALID_OFFSETS: "The highlight's offsets don't match its quote",
  NO_ARTICLE: "This card has no saved article to highlight",
  NOT_FOUND: "Highlight not found",
  NOTE_TOO_LONG: NOTE_TOO_LONG_MESSAGE,
  QUOTE_NOT_FOUND: "The quote isn't in this card's saved article",
  QUOTE_TOO_LONG: QUOTE_TOO_LONG_MESSAGE,
  RATE_LIMITED: "Too many changes. Try again in a moment.",
} as const;

const fail = Effect.fnUntraced(function* (
  code: string,
  message: string,
  extra: Record<string, unknown> = {}
): Effect.fn.Return<never, ReadError> {
  return yield* Effect.fail(refuse(code, message, extra));
});

const loadCardHighlights = (
  ctx: WriteContext,
  cardId: string
): Effect.Effect<HighlightDoc[]> =>
  ctx.docs.all<HighlightDoc>(
    highlights,
    ctx.docs
      .sql`WHERE card_id = ${cardId} ORDER BY created_at, creation_time LIMIT ${MAX_HIGHLIGHTS_PER_CARD * 2}`
  );

const isAnchored = (
  row: HighlightDoc
): row is HighlightDoc & { end: number; start: number } =>
  row.unanchored !== true && row.start !== undefined && row.end !== undefined;

const assertAccountNotDeleting = Effect.fnUntraced(function* (
  ctx: WriteContext
) {
  if (ctx.account.deleting) {
    return yield* fail(
      "ACCOUNT_DELETION_IN_PROGRESS",
      "Account deletion is already in progress"
    );
  }
});

const limitWrites = Effect.fnUntraced(function* (ctx: WriteContext) {
  const allowed = yield* spendLimit(ctx, "highlightWrites", {
    key: ctx.teakUserId,
  });
  if (!allowed.ok) {
    return yield* fail("RATE_LIMITED", HIGHLIGHT_ERROR_MESSAGES.RATE_LIMITED, {
      limit: RATE_LIMIT_CONFIG.highlightWrites.capacity,
      retryAt: ctx.now + allowed.retryAfter,
    });
  }
});

const assertNote = Effect.fnUntraced(function* (note: string | undefined) {
  if (note !== undefined && highlightLength(note) > MAX_HIGHLIGHT_NOTE_CHARS) {
    return yield* fail("INVALID_INPUT", HIGHLIGHT_ERROR_MESSAGES.NOTE_TOO_LONG);
  }
});

const assertQuote = Effect.fnUntraced(function* (quote: string) {
  if (!quote.trim()) {
    return yield* fail("INVALID_INPUT", HIGHLIGHT_ERROR_MESSAGES.EMPTY_QUOTE);
  }
  if (highlightLength(quote) > MAX_HIGHLIGHT_QUOTE_CHARS) {
    return yield* fail(
      "INVALID_INPUT",
      HIGHLIGHT_ERROR_MESSAGES.QUOTE_TOO_LONG
    );
  }
});

const recordCount = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc,
  count: number,
  now: number
) {
  const dropSnapshot =
    count > 0 &&
    card.pendingPageSnapshotKey !== undefined &&
    card.pageArchive !== undefined &&
    !(yield* isCardRunInFlight(ctx, card));
  if (dropSnapshot) {
    yield* queueObjectDeletion(ctx, card.pendingPageSnapshotKey);
  }
  yield* patchCard(ctx, card.id, {
    hasHighlights: count > 0 ? true : undefined,
    highlightCount: count > 0 ? count : undefined,
    ...(dropSnapshot
      ? { pendingPageSnapshotKey: undefined, pendingPageSnapshotAt: undefined }
      : {}),
    updatedAt: now,
  });
});

export const ownedCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
): Effect.fn.Return<CardDoc, ReadError> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return yield* fail("NOT_FOUND", HIGHLIGHT_ERROR_MESSAGES.CARD_NOT_FOUND);
  }
  return card;
});

const ownedHighlight = Effect.fnUntraced(function* (
  ctx: WriteContext,
  highlightId: string
): Effect.fn.Return<HighlightDoc, ReadError> {
  const row = yield* ctx.docs.get<HighlightDoc>(highlights, highlightId);
  if (!row) {
    return yield* fail("NOT_FOUND", HIGHLIGHT_ERROR_MESSAGES.NOT_FOUND);
  }
  return row;
});

export const highlightableArticle = Effect.fnUntraced(function* (
  card: CardDoc
): Effect.fn.Return<ArticleDoc, ReadError> {
  if (
    card.type !== "link" ||
    card.isDeleted === true ||
    card.article?.status !== "ready"
  ) {
    return yield* fail("NO_ARTICLE", HIGHLIGHT_ERROR_MESSAGES.NO_ARTICLE);
  }
  return card.article;
});

const spanOf = (row: HighlightDoc & { end: number; start: number }) => ({
  start: row.start,
  end: row.end,
  quote: row.quote,
  ...(row.prefix === undefined ? {} : { prefix: row.prefix }),
  ...(row.suffix === undefined ? {} : { suffix: row.suffix }),
});

interface Placement {
  createdAt: number;
  id?: string;
  note?: string;
  span: HighlightSpan;
}

const placeSpan = Effect.fnUntraced(function* (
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
): Effect.fn.Return<{ delta: number; id: string; merged: boolean }, ReadError> {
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
    return yield* fail(
      "INVALID_INPUT",
      HIGHLIGHT_ERROR_MESSAGES.QUOTE_TOO_LONG
    );
  }
  if (group.length === 0 && placement.id) {
    yield* ctx.docs.patch(highlights, placement.id, {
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
    const id = yield* ctx.docs.insert(highlights, {
      cardId: card.id,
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
      id: row.id as string | undefined,
      note: row.note,
    })),
    { createdAt: placement.createdAt, id: placement.id, note: placement.note },
  ].sort((a, b) => a.createdAt - b.createdAt);
  const keeperId = members.find((member) => member.id !== undefined)
    ?.id as string;
  const note = members.find((member) => cleanHighlightNote(member.note))?.note;
  yield* ctx.docs.patch(highlights, keeperId, {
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
      yield* ctx.docs.delete(highlights, member.id);
      removed += 1;
    }
  }
  return { delta: -removed, id: keeperId, merged: true };
});

export interface CreateHighlightArgs {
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

const highlightRow = Effect.fnUntraced(function* (
  ctx: WriteContext,
  id: string
) {
  return (yield* ctx.docs.get<HighlightDoc>(highlights, id)) as HighlightDoc;
});

export const createHighlight = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: CreateHighlightArgs,
  source: "reader" | "api"
): Effect.fn.Return<CreateHighlightResult, ReadError> {
  const userId = ctx.teakUserId;
  const card = yield* ownedCard(ctx, args.cardId);
  const article = yield* highlightableArticle(card);
  if (args.articleKey !== article.textKey) {
    return yield* fail("CONFLICT", HIGHLIGHT_ERROR_MESSAGES.ARTICLE_CHANGED);
  }
  yield* assertAccountNotDeleting(ctx);
  yield* assertQuote(args.quote);
  const note = cleanHighlightNote(args.note);
  yield* assertNote(note);
  if (!(
    Number.isSafeInteger(args.start) &&
    Number.isSafeInteger(args.end) &&
    args.start >= 0 &&
    args.end > args.start &&
    args.end - args.start === args.quote.length
  )) {
    return yield* fail(
      "INVALID_INPUT",
      HIGHLIGHT_ERROR_MESSAGES.INVALID_OFFSETS
    );
  }
  yield* limitWrites(ctx);
  const rows = yield* loadCardHighlights(ctx, card.id);
  const same = rows.find(
    (row) => isAnchored(row) && row.start === args.start && row.end === args.end
  );
  if (same) {
    if (note === undefined || cleanHighlightNote(same.note) !== undefined) {
      return { created: false, highlight: same, merged: false };
    }
    const now = ctx.now;
    yield* ctx.docs.patch(highlights, same.id, { note, updatedAt: now });
    yield* patchCard(ctx, card.id, { updatedAt: now });
    yield* onCardChanged(ctx, card.id);
    yield* queueBackendEvent(ctx, "highlight_note_saved", userId, {
      cleared: false,
      source,
    });
    return {
      created: false,
      highlight: yield* highlightRow(ctx, same.id),
      merged: false,
    };
  }
  const span: HighlightSpan = {
    start: args.start,
    end: args.end,
    quote: args.quote,
    ...(args.prefix === undefined
      ? {}
      : { prefix: args.prefix.slice(-HIGHLIGHT_CONTEXT_CHARS) }),
    ...(args.suffix === undefined
      ? {}
      : { suffix: cutText(args.suffix, HIGHLIGHT_CONTEXT_CHARS) }),
  };
  const overlaps = rows.some(
    (row) => isAnchored(row) && spansOverlap(row, span)
  );
  if (!overlaps && rows.length >= MAX_HIGHLIGHTS_PER_CARD) {
    return yield* fail(
      "HIGHLIGHT_LIMIT",
      HIGHLIGHT_ERROR_MESSAGES.HIGHLIGHT_LIMIT,
      {
        limit: MAX_HIGHLIGHTS_PER_CARD,
      }
    );
  }
  const now = ctx.now;
  const placed = yield* placeSpan(ctx, {
    articleKey: article.textKey,
    card,
    others: rows,
    placement: { createdAt: now, note, span },
    source,
  });
  yield* recordCount(ctx, card, rows.length + placed.delta, now);
  yield* queueBackendEvent(ctx, "highlight_created", userId, {
    merged: placed.merged,
    source,
  });
  return {
    created: !placed.merged,
    highlight: yield* highlightRow(ctx, placed.id),
    merged: placed.merged,
  };
});

export const updateHighlightNote = Effect.fnUntraced(function* (
  ctx: WriteContext,
  highlightId: string,
  rawNote: string | null,
  source: "reader" | "api"
): Effect.fn.Return<HighlightDoc, ReadError> {
  const row = yield* ownedHighlight(ctx, highlightId);
  yield* assertAccountNotDeleting(ctx);
  const note = cleanHighlightNote(rawNote);
  yield* assertNote(note);
  if (note === row.note) {
    return row;
  }
  yield* limitWrites(ctx);
  const now = ctx.now;
  yield* ctx.docs.patch(highlights, row.id, { note, updatedAt: now });
  if (yield* ctx.docs.get<CardDoc>(cards, row.cardId)) {
    yield* patchCard(ctx, row.cardId, { updatedAt: now });
    yield* onCardChanged(ctx, row.cardId);
  }
  yield* queueBackendEvent(ctx, "highlight_note_saved", ctx.teakUserId, {
    cleared: note === undefined,
    source,
  });
  return yield* highlightRow(ctx, row.id);
});

export const removeHighlight = Effect.fnUntraced(function* (
  ctx: WriteContext,
  highlightId: string,
  source: "reader" | "api"
): Effect.fn.Return<HighlightDoc, ReadError> {
  const row = yield* ownedHighlight(ctx, highlightId);
  yield* assertAccountNotDeleting(ctx);
  yield* limitWrites(ctx);
  yield* ctx.docs.delete(highlights, row.id);
  const card = yield* ctx.docs.get<CardDoc>(cards, row.cardId);
  if (card) {
    yield* recordCount(
      ctx,
      card,
      (yield* loadCardHighlights(ctx, card.id)).length,
      ctx.now
    );
  }
  yield* queueBackendEvent(ctx, "highlight_removed", ctx.teakUserId, {
    source,
  });
  return row;
});

export type HighlightAnchor = HighlightSpan & { highlightId: string };

export const pendingAnchors = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  const article = card?.article?.status === "ready" ? card.article : null;
  if (!(card?.hasHighlights && article) || card.isDeleted) {
    return null;
  }
  const pending = (yield* loadCardHighlights(ctx, cardId))
    .filter((row) => row.unanchored === true)
    .map((row) => ({ highlightId: row.id, quote: row.quote }));
  return pending.length > 0
    ? {
        imageCount: article.imageKeys.length,
        textKey: article.textKey,
        title:
          article.title ??
          card.metadataTitle ??
          card.metadata?.linkPreview?.title ??
          undefined,
        pending,
      }
    : null;
});

export const applyAnchors = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    anchors,
    cardId,
    textKey,
  }: { anchors: HighlightAnchor[]; cardId: string; textKey: string }
): Effect.fn.Return<number, ReadError> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (card?.article?.status !== "ready" || card.article.textKey !== textKey) {
    return 0;
  }
  let rows = yield* loadCardHighlights(ctx, cardId);
  let placedCount = 0;
  for (const { highlightId, ...span } of anchors) {
    const row = rows.find((candidate) => candidate.id === highlightId);
    if (row?.unanchored !== true) {
      continue;
    }
    const placed = yield* placeSpan(ctx, {
      articleKey: textKey,
      capQuote: false,
      card,
      others: rows.filter((candidate) => candidate.id !== row.id),
      placement: {
        createdAt: row.createdAt,
        id: row.id,
        note: row.note,
        span,
      },
      source: row.source,
    });
    placedCount += 1;
    if (placed.merged) {
      rows = yield* loadCardHighlights(ctx, cardId);
    } else {
      const fresh = yield* ctx.docs.get<HighlightDoc>(highlights, placed.id);
      rows = rows.map((candidate) =>
        candidate.id === placed.id && fresh ? fresh : candidate
      );
    }
  }
  if (placedCount > 0) {
    yield* recordCount(ctx, card, rows.length, ctx.now);
  }
  return placedCount;
});

export const insertImportedHighlights = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: Pick<CardDoc, "id">,
  imported: { note?: string; quote: string }[],
  now = ctx.now
): Effect.fn.Return<number> {
  const existing = yield* loadCardHighlights(ctx, card.id);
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
    yield* ctx.docs.insert(highlights, {
      cardId: card.id,
      quote,
      ...(note ? { note } : {}),
      unanchored: true,
      source: "import",
      createdAt: now + written,
      updatedAt: now,
    });
    written += 1;
  }
  if (written > 0) {
    const fresh = yield* ctx.docs.get<CardDoc>(cards, card.id);
    if (fresh) {
      yield* recordCount(ctx, fresh, existing.length + written, now);
    }
    yield* queueBackendEvent(ctx, "highlight_created", ctx.teakUserId, {
      count: written,
      merged: false,
      source: "import",
    });
  }
  return written;
});
