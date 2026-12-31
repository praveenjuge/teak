import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/shared/highlights/constants";
import { Effect } from "effect";
import type { Fragment } from "effect/sql/Statement";
import type { Doc } from "../documents/model";
import type { AnyTable } from "../schema/table";
import {
  cardEmbeddings,
  cardTextContents,
  highlights,
  linkChecks,
  linkedPdfs,
} from "../vault/schema";
import type { WriteContext } from "../writes/context";
import type { VaultDoc } from "../writes/store";
import { queueObjectDeletion } from "../writes/outbox";

// The rows that hang off one card besides its search, tag, folder and link
// rows: its stored text, its link check, its linked PDF, its highlights and
// its embedding's ledger row (`card/textContents.ts`, `linkCheckRows.ts`,
// `linkedPdfRows.ts`, `highlight/highlightRows.ts`, `embedding/state.ts`).

type CardDoc = Doc<"cards">;

const MAX_TEXT_ROWS_PER_CARD = 33;
const EMBED_DEBOUNCE_MS = 30_000;

const rowsWhere = <D extends VaultDoc>(
  ctx: WriteContext,
  table: AnyTable,
  where: Fragment,
  limit: number
): Effect.Effect<D[]> =>
  ctx.docs.all<D>(
    table,
    ctx.docs.sql`WHERE ${where} ORDER BY creation_time LIMIT ${limit}`
  );

const uniqueRow = Effect.fnUntraced(function* <D extends VaultDoc>(
  ctx: WriteContext,
  table: AnyTable,
  where: Fragment
): Effect.fn.Return<D | null> {
  const rows = yield* rowsWhere<D>(ctx, table, where, 2);
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  return rows[0] ?? null;
});

export const deleteCardTextRows = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  for (const row of yield* rowsWhere(
    ctx,
    cardTextContents,
    ctx.docs.sql`card_id = ${cardId}`,
    MAX_TEXT_ROWS_PER_CARD
  )) {
    yield* ctx.docs.delete(cardTextContents, row.id);
  }
});

export const deleteArticleTextRow = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  const row = (yield* rowsWhere<Doc<"cardTextContents">>(
    ctx,
    cardTextContents,
    ctx.docs.sql`card_id = ${cardId}`,
    MAX_TEXT_ROWS_PER_CARD
  )).find((text) => text.kind === "article");
  if (row) {
    yield* ctx.docs.delete(cardTextContents, row.id);
  }
});

export const deleteLinkCheckRows = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  const row = yield* uniqueRow(
    ctx,
    linkChecks,
    ctx.docs.sql`card_id = ${cardId}`
  );
  if (row) {
    yield* ctx.docs.delete(linkChecks, row.id);
  }
});

export const deleteLinkedPdfRowsAsLink = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  const row = yield* uniqueRow<Doc<"linkedPdfs">>(
    ctx,
    linkedPdfs,
    ctx.docs.sql`source_card_id = ${cardId}`
  );
  if (!row) {
    return;
  }
  if (row.status !== "done") {
    yield* queueObjectDeletion(ctx, row.fileKey);
  }
  yield* ctx.docs.delete(linkedPdfs, row.id);
});

export const deleteLinkedPdfRowsAsDocument = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  const row = yield* uniqueRow(
    ctx,
    linkedPdfs,
    ctx.docs.sql`card_id = ${cardId}`
  );
  if (row) {
    yield* ctx.docs.delete(linkedPdfs, row.id);
  }
});

export const deleteCardHighlightRows = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  for (const row of yield* ctx.docs.all<Doc<"highlights">>(
    highlights,
    ctx.docs
      .sql`WHERE card_id = ${cardId} ORDER BY created_at, creation_time LIMIT ${MAX_HIGHLIGHTS_PER_CARD * 2}`
  )) {
    yield* ctx.docs.delete(highlights, row.id);
  }
});

const embeddingRow = (ctx: WriteContext, cardId: string) =>
  uniqueRow<Doc<"cardEmbeddings">>(
    ctx,
    cardEmbeddings,
    ctx.docs.sql`card_id = ${cardId}`
  );

export const markCardForEmbedding = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  const row = yield* embeddingRow(ctx, cardId);
  if (row?.pendingVectorDeleteAt !== undefined) {
    return;
  }
  const dueAt = ctx.now + EMBED_DEBOUNCE_MS;
  if (row) {
    yield* ctx.docs.patch(cardEmbeddings, row.id, {
      attempts: undefined,
      dueAt,
      lastError: undefined,
    });
  } else {
    yield* ctx.docs.insert(cardEmbeddings, { cardId, dueAt });
  }
});

/**
 * `tombstoneCardEmbedding`: a deleted card's vector is due to be deleted
 * (the embedding job deletes it). A card never
 * embedded just loses its row.
 */
export const tombstoneCardEmbedding = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
) {
  const row = yield* embeddingRow(ctx, cardId);
  if (!row || row.pendingVectorDeleteAt !== undefined) {
    return;
  }
  if (row.shard === undefined) {
    yield* ctx.docs.delete(cardEmbeddings, row.id);
    return;
  }
  yield* ctx.docs.patch(cardEmbeddings, row.id, {
    dueAt: undefined,
    pendingVectorDeleteAt: ctx.now,
  });
});

const EMBEDDING_TEXT_FIELDS = [
  "aiOcrText",
  "aiSummary",
  "aiTags",
  "content",
  "metadata",
  "metadataDescription",
  "metadataTitle",
  "notes",
  "tags",
  "url",
  "visualStyles",
] as const satisfies readonly (keyof CardDoc)[];

export const EMBEDDING_INPUT_FIELDS = [
  ...EMBEDDING_TEXT_FIELDS,
  "type",
  "article",
  "documentTextKey",
  "hasExtractedText",
  "aiTranscriptCharCount",
] as const satisfies readonly (keyof CardDoc)[];

const embeddingInputOf = (
  card: CardDoc,
  field: (typeof EMBEDDING_INPUT_FIELDS)[number]
) =>
  field === "article"
    ? card.article?.status === "ready" && card.article.textKey
    : card[field];

export const embeddingInputsChanged = (
  previous: CardDoc,
  card: CardDoc
): boolean =>
  EMBEDDING_INPUT_FIELDS.some(
    (field) =>
      JSON.stringify(embeddingInputOf(previous, field)) !==
      JSON.stringify(embeddingInputOf(card, field))
  );
