import {
  HighlightCreateRequest,
  HighlightUpdateRequest,
} from "@teak/api/schemas/library";
import { anchorQuote } from "@teak/shared/highlights/anchor";
import { markdownToReaderText } from "@teak/shared/highlights/readerText";
import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import { Effect } from "effect";
import { isTeakApp } from "../auth/v1Caller";
import { readOwnCard } from "../cards/reads";
import { readStoredText } from "../cards/v1/cardContent";
import type { V1Write, V1WriteCall } from "../cards/v1/writes";
import { decodeInput } from "../reads/v1/appBacked";
import { V1Error } from "../reads/v1/envelope";
import { refuse } from "../writes/context";
import { vaultWrite } from "../writes/run";
import {
  type CreateHighlightResult,
  createHighlight,
  HIGHLIGHT_ERROR_MESSAGES,
  highlightableArticle,
  removeHighlight,
  updateHighlightNote,
} from "./highlights";
import { serializeHighlight } from "./v1Reads";

// The `/v1` highlights writes in the backend (`publicApi/http/highlights.ts`).
// A new highlight is found by its quote in the card's article as the reader
// shows it, read from storage before the write starts, unless it comes with
// the offsets the reader measured. Teak's own apps make highlights in the
// reader; every other caller through the API.

const sourceOf = (call: V1WriteCall) =>
  isTeakApp(call.cardSource) ? "reader" : "api";

/** A create's answer: the highlight, and whether it merged with others. */
const createdAnswer = (result: CreateHighlightResult) => ({
  status: result.created ? 201 : 200,
  body: { ...serializeHighlight(result.highlight), merged: result.merged },
});

/**
 * `getHighlightArticleForUser`: the card's article to find a quote in, or
 * NOT_FOUND / NO_ARTICLE.
 */
const highlightArticle = (call: V1WriteCall, cardId: string) => {
  const card = readOwnCard(call.read, cardId);
  if (!card) {
    throw refuse("NOT_FOUND", HIGHLIGHT_ERROR_MESSAGES.CARD_NOT_FOUND);
  }
  const article = highlightableArticle(card);
  return {
    cardId: card._id,
    imageCount: article.imageKeys.length,
    textKey: article.textKey,
    // `readerTitleOf`: what the reader shows as the title.
    title:
      article.title ??
      card.metadataTitle ??
      card.metadata?.linkPreview?.title ??
      undefined,
  };
};

/**
 * POST /v1/cards/{cardId}/highlights: finds the quote in the card's saved
 * article (the first match, unless `prefix` or `suffix` points at another)
 * and highlights it, or highlights the span `articleKey`, `start` and `end`
 * name. 201 for a new highlight; 200 when the passage was highlighted
 * already, or the new one merged into one it overlapped.
 */
const createCardHighlight: V1Write = Effect.fn("v1.createHighlight")(
  function* (call) {
    const { articleKey, end, note, prefix, quote, start, suffix } = decodeInput(
      HighlightCreateRequest,
      call.body
    );
    const span =
      articleKey === undefined || start === undefined || end === undefined
        ? null
        : { articleKey, end, start };
    if (span) {
      return createdAnswer(
        yield* vaultWrite(call.stores, call.prepare, (ctx) =>
          createHighlight(
            ctx,
            {
              cardId: call.params.cardId ?? "",
              ...span,
              quote,
              ...(prefix === undefined ? {} : { prefix }),
              ...(suffix === undefined ? {} : { suffix }),
              ...(note?.trim() ? { note } : {}),
            },
            sourceOf(call)
          )
        )
      );
    }
    const source = highlightArticle(call, call.params.cardId ?? "");
    const text = yield* Effect.tryPromise({
      try: async () =>
        markdownToReaderText(
          await readStoredText(call.read.env, source.textKey),
          { imageCount: source.imageCount, title: source.title }
        ),
      catch: (error) => error,
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("[publicApi] article text unreadable", {
          cardId: source.cardId,
          message: error instanceof Error ? error.message : String(error),
        }).pipe(
          Effect.andThen(
            Effect.fail(
              new V1Error(
                503,
                "SERVICE_UNAVAILABLE",
                "The saved article couldn't be read. Try again."
              )
            )
          )
        )
      )
    );
    const anchor = anchorQuote(text, { quote, prefix, suffix });
    if (!anchor) {
      return yield* Effect.fail(
        new V1Error(
          422,
          "QUOTE_NOT_FOUND",
          HIGHLIGHT_ERROR_MESSAGES.QUOTE_NOT_FOUND
        )
      );
    }
    const result = yield* vaultWrite(call.stores, call.prepare, (ctx) =>
      createHighlight(
        ctx,
        {
          cardId: source.cardId,
          // The text the quote was found in: a card whose article changed
          // since refuses the offsets.
          articleKey: source.textKey,
          quote: text.slice(anchor.start, anchor.end),
          prefix: anchor.prefix,
          suffix: anchor.suffix,
          start: anchor.start,
          end: anchor.end,
          ...(note?.trim() ? { note } : {}),
        },
        sourceOf(call)
      )
    );
    return createdAnswer(result);
  }
);

/** PATCH /v1/highlights/{highlightId}: a note, or null to clear it. */
const updateHighlight: V1Write = Effect.fn("v1.updateHighlight")(
  function* (call) {
    const { note } = decodeInput(HighlightUpdateRequest, call.body);
    const highlight = yield* vaultWrite(call.stores, call.prepare, (ctx) =>
      updateHighlightNote(
        ctx,
        call.params.highlightId ?? "",
        note,
        sourceOf(call)
      )
    );
    return { status: 200, body: serializeHighlight(highlight) };
  }
);

/** DELETE /v1/highlights/{highlightId}. */
const deleteHighlight: V1Write = Effect.fn("v1.deleteHighlight")(
  function* (call) {
    yield* vaultWrite(call.stores, call.prepare, (ctx) =>
      removeHighlight(ctx, call.params.highlightId ?? "", sourceOf(call))
    );
    return { status: 204, body: null };
  }
);

// The `/v1` highlights writes in the backend.
export const HIGHLIGHT_V1_WRITES: Partial<
  Record<PublicApiOperationId, V1Write>
> = {
  createHighlight: createCardHighlight,
  updateHighlight,
  deleteHighlight,
};

/**
 * Each operation's message for an unexpected failure (its JSON 500). The
 * highlight operations have none of their own: "The request failed".
 */
export const HIGHLIGHT_V1_FAILURE_MESSAGES: Partial<
  Record<PublicApiOperationId, string>
> = {};
