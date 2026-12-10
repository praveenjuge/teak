import { anchorQuote } from "@teak/shared/highlights/anchor";
import {
  highlightLength,
  MAX_HIGHLIGHT_NOTE_CHARS,
  MAX_HIGHLIGHT_QUOTE_CHARS,
} from "@teak/shared/highlights/constants";
import { markdownToReaderText } from "@teak/shared/highlights/readerText";
import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import { isTeakApp } from "../../auth/v1Caller";
import { readOwnCard } from "../../cards/reads";
import { readStoredText } from "../../cards/v1/cardContent";
import type { V1Write, V1WriteCall } from "../../cards/v1/writes";
import { serializeHighlight } from "../../reads/library/v1";
import { V1Error } from "../../reads/v1/envelope";
import { refuse } from "../context";
import { runWrite } from "../run";
import {
  type CreateHighlightResult,
  createHighlight,
  HIGHLIGHT_ERROR_MESSAGES,
  highlightableArticle,
  removeHighlight,
  updateHighlightNote,
} from "./highlights";

// The `/v1` highlights writes in the backend (`publicApi/http/highlights.ts`).
// A new highlight is found by its quote in the card's article as the reader
// shows it, read from storage before the write starts, unless it comes with
// the offsets the reader measured. Teak's own apps make highlights in the
// reader; every other caller through the API.

const sourceOf = (call: V1WriteCall) =>
  isTeakApp(call.cardSource) ? "reader" : "api";

const invalid = (message: string) => new V1Error(400, "INVALID_INPUT", message);

const objectBody = (body: unknown): Record<string, unknown> => {
  if (body && typeof body === "object" && !Array.isArray(body)) {
    return body as Record<string, unknown>;
  }
  throw invalid("Send a JSON object");
};

const optionalText = (
  payload: Record<string, unknown>,
  key: string
): string | undefined => {
  const value = payload[key];
  if (value === undefined || value === null) {
    return;
  }
  if (typeof value !== "string") {
    throw invalid(`\`${key}\` must be a string`);
  }
  return value;
};

const assertNoteLength = (note: string | undefined) => {
  if (
    note !== undefined &&
    highlightLength(note.trim()) > MAX_HIGHLIGHT_NOTE_CHARS
  ) {
    throw invalid(HIGHLIGHT_ERROR_MESSAGES.NOTE_TOO_LONG);
  }
};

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
 * `articleKey`, `start` and `end` when the body has them: all three, or
 * none.
 */
const measuredSpan = (payload: Record<string, unknown>) => {
  const articleKey = optionalText(payload, "articleKey");
  const { end, start } = payload;
  if (articleKey === undefined && start === undefined && end === undefined) {
    return null;
  }
  if (
    !(articleKey && Number.isSafeInteger(start) && Number.isSafeInteger(end))
  ) {
    throw invalid("Send `articleKey`, `start` and `end` together");
  }
  return { articleKey, end: end as number, start: start as number };
};

/**
 * POST /v1/cards/{cardId}/highlights: finds the quote in the card's saved
 * article (the first match, unless `prefix` or `suffix` points at another)
 * and highlights it, or highlights the span `articleKey`, `start` and `end`
 * name. 201 for a new highlight; 200 when the passage was highlighted
 * already, or the new one merged into one it overlapped.
 */
const createCardHighlight: V1Write = async (call) => {
  const payload = objectBody(call.body);
  const quote = payload.quote;
  if (typeof quote !== "string" || !quote.trim()) {
    throw invalid("`quote` must be the text to highlight");
  }
  if (highlightLength(quote.trim()) > MAX_HIGHLIGHT_QUOTE_CHARS) {
    throw invalid(HIGHLIGHT_ERROR_MESSAGES.QUOTE_TOO_LONG);
  }
  const note = optionalText(payload, "note");
  const prefix = optionalText(payload, "prefix");
  const suffix = optionalText(payload, "suffix");
  assertNoteLength(note);
  const span = measuredSpan(payload);
  if (span) {
    return createdAnswer(
      await runWrite(call.stores, call.prepare, (ctx) =>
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
  let text: string;
  try {
    text = markdownToReaderText(
      await readStoredText(call.read.env, source.textKey),
      { imageCount: source.imageCount, title: source.title }
    );
  } catch (error) {
    console.warn("[publicApi] article text unreadable", {
      cardId: source.cardId,
      message: error instanceof Error ? error.message : String(error),
    });
    throw new V1Error(
      503,
      "SERVICE_UNAVAILABLE",
      "The saved article couldn't be read. Try again."
    );
  }
  const anchor = anchorQuote(text, { quote, prefix, suffix });
  if (!anchor) {
    throw new V1Error(
      422,
      "QUOTE_NOT_FOUND",
      HIGHLIGHT_ERROR_MESSAGES.QUOTE_NOT_FOUND
    );
  }
  const result = await runWrite(call.stores, call.prepare, (ctx) =>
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
};

/** PATCH /v1/highlights/{highlightId}: a note, or null to clear it. */
const updateHighlight: V1Write = async (call) => {
  const payload = objectBody(call.body);
  const note = payload.note;
  if (!("note" in payload) || (note !== null && typeof note !== "string")) {
    throw invalid("`note` must be a string, or null to clear it");
  }
  assertNoteLength(note ?? undefined);
  const highlight = await runWrite(call.stores, call.prepare, (ctx) =>
    updateHighlightNote(
      ctx,
      call.params.highlightId ?? "",
      note,
      sourceOf(call)
    )
  );
  return { status: 200, body: serializeHighlight(highlight) };
};

/** DELETE /v1/highlights/{highlightId}. */
const deleteHighlight: V1Write = async (call) => {
  await runWrite(call.stores, call.prepare, (ctx) =>
    removeHighlight(ctx, call.params.highlightId ?? "", sourceOf(call))
  );
  return { status: 204, body: null };
};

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
