import type { V1Schema } from "@teak/api/operations";
import {
  type HighlightSpan,
  spansOverlap,
  unionSpans,
} from "@teak/shared/highlights/anchor";
import { cleanHighlightNote } from "@teak/shared/highlights/constants";
import { Deferred, Effect, Exit } from "effect";
import { appErrorData } from "@/lib/serverErrors";

export type CardHighlight = V1Schema<"Highlight">;

export interface NewHighlight extends HighlightSpan {
  /** The article the offsets were measured in (`cards.article.textKey`). */
  articleKey: string;
  note?: string;
}

export const isAnchored = (
  highlight: CardHighlight
): highlight is CardHighlight & { end: number; start: number } =>
  highlight.anchored && highlight.start !== null && highlight.end !== null;

/** A highlight's span, with the context `anchor` takes. */
const spanOf = (row: CardHighlight & { end: number; start: number }) => ({
  start: row.start,
  end: row.end,
  quote: row.quote,
  ...(row.prefix === null ? {} : { prefix: row.prefix }),
  ...(row.suffix === null ? {} : { suffix: row.suffix }),
});

const inArticleOrder = (list: CardHighlight[]): CardHighlight[] =>
  [...list].sort(
    (a, b) =>
      (isAnchored(a) ? a.start : Number.POSITIVE_INFINITY) -
        (isAnchored(b) ? b.start : Number.POSITIVE_INFINITY) ||
      a.createdAt - b.createdAt
  );

/**
 * The list as it will be once a highlight is made, as the server makes it:
 * the same passage again changes nothing, and one that overlaps others
 * merges with them into the oldest, which keeps the first note.
 */
export const withNewHighlight = (
  list: readonly CardHighlight[],
  input: NewHighlight,
  stamp: { cardId: string; id: string; now: number }
): { list: CardHighlight[]; merged: boolean } => {
  if (
    list.some(
      (row) =>
        isAnchored(row) && row.start === input.start && row.end === input.end
    )
  ) {
    return { list: [...list], merged: false };
  }
  const group: CardHighlight[] = [];
  let union: HighlightSpan = input;
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of list) {
      if (isAnchored(row) && !group.includes(row) && spansOverlap(union, row)) {
        group.push(row);
        union = unionSpans(union, spanOf(row));
        grew = true;
      }
    }
  }
  const fields = {
    articleKey: input.articleKey,
    quote: union.quote,
    start: union.start,
    end: union.end,
    prefix: union.prefix ?? null,
    suffix: union.suffix ?? null,
    updatedAt: stamp.now,
  };
  if (group.length === 0) {
    const created: CardHighlight = {
      id: stamp.id,
      cardId: stamp.cardId,
      ...fields,
      note: cleanHighlightNote(input.note)
        ? (input.note?.trim() ?? null)
        : null,
      anchored: true,
      source: "reader",
      createdAt: stamp.now,
    };
    return { list: inArticleOrder([...list, created]), merged: false };
  }
  const members = [...group].sort((a, b) => a.createdAt - b.createdAt);
  const keeper = members[0] as CardHighlight;
  const note =
    members.find((row) => cleanHighlightNote(row.note))?.note ??
    cleanHighlightNote(input.note) ??
    null;
  const kept = { ...keeper, ...fields, note };
  return {
    list: inArticleOrder([...list.filter((row) => !group.includes(row)), kept]),
    merged: true,
  };
};

export type HighlightProblem =
  | "failed"
  | "limit"
  | "noArticle"
  | "rateLimited"
  | "tooLong";

export const highlightProblem = (error: unknown): HighlightProblem => {
  const { code, message } = appErrorData(error);
  switch (code) {
    case "RATE_LIMITED":
      return "rateLimited";
    case "HIGHLIGHT_LIMIT":
      return "limit";
    case "NO_ARTICLE":
      return "noArticle";
    case "INVALID_INPUT":
      return message?.startsWith("Highlights can be up to")
        ? "tooLong"
        : "failed";
    default:
      return "failed";
  }
};

/**
 * What Undo makes again after a highlight is removed: the same passage in the
 * article it was made in. A highlight still waiting for its article has
 * nothing to point at, so it can't come back that way.
 */
export const undoRemovalInput = (
  highlight: CardHighlight
): NewHighlight | null => {
  const { articleKey } = highlight;
  if (!(isAnchored(highlight) && articleKey)) {
    return null;
  }
  return {
    articleKey,
    ...spanOf(highlight),
    ...(highlight.note ? { note: highlight.note } : {}),
  };
};

/** The highlight whose note is open, and the text it covered when opened. */
export interface OpenedHighlight {
  end: number;
  id: string;
  start: number;
}

/**
 * The highlight an open note belongs to. A new highlight shows under a
 * temporary id until its create returns, and the server's row then takes its
 * place under another id: the note stays open on the row covering the same
 * text instead of closing under the reader's hands.
 */
export const findOpenHighlight = (
  highlights: CardHighlight[],
  opened: OpenedHighlight | null
): CardHighlight | undefined => {
  if (!opened) {
    return undefined;
  }
  return (
    highlights.find(
      (highlight) => highlight.id === opened.id && isAnchored(highlight)
    ) ??
    highlights.find(
      (highlight) => isAnchored(highlight) && spansOverlap(opened, highlight)
    )
  );
};

const OPTIMISTIC_ID_PREFIX = "optimistic-";

/**
 * The id a new highlight shows until its create returns the real one. It
 * comes from the passage, not a counter: an optimistic update runs again
 * whenever query results arrive, and the row must keep its id each
 * time.
 */
export const optimisticHighlightId = (span: {
  end: number;
  start: number;
}): string => `${OPTIMISTIC_ID_PREFIX}${span.start}-${span.end}`;

/**
 * The server id each optimistic highlight turns into. A note typed, or a
 * removal asked for, while a new highlight is still being saved waits for
 * its real id instead of sending the temporary one, which the server
 * refuses.
 */
export const createPendingHighlightIds = () => {
  const pending = new Map<string, Deferred.Deferred<string | null>>();
  return {
    /** `saving`, with its id kept for `tempId` once it's saved. */
    track<A extends { id: string }, E, R>(
      tempId: string,
      saving: Effect.Effect<A, E, R>
    ): Effect.Effect<A, E, R> {
      const saved = Deferred.makeUnsafe<string | null>();
      pending.set(tempId, saved);
      return saving.pipe(
        Effect.onExit((exit) =>
          Deferred.succeed(saved, Exit.isSuccess(exit) ? exit.value.id : null)
        )
      );
    },
    resolve(id: string): Effect.Effect<string | null> {
      if (!id.startsWith(OPTIMISTIC_ID_PREFIX)) {
        return Effect.succeed(id);
      }
      const saved = pending.get(id);
      return saved ? Deferred.await(saved) : Effect.succeed(null);
    },
  };
};
