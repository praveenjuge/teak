import type { Doc } from "@teak/convex/_generated/dataModel";
import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/convex/shared/highlights/constants";
import { asc, eq } from "drizzle-orm";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import {
  cardEmbeddings,
  cardTextContents,
  highlights,
  linkChecks,
  linkedPdfs,
} from "../../vault/schema";
import type { WriteContext } from "../context";
import { queueObjectDeletion } from "../outbox";

// The rows that hang off one card besides its search, tag, folder and link
// rows: its stored text, its link check, its linked PDF, its highlights and
// its embedding's ledger row (`card/textContents.ts`, `linkCheckRows.ts`,
// `linkedPdfRows.ts`, `highlight/highlightRows.ts`, `embedding/state.ts`).

type CardDoc = Doc<"cards">;

const MAX_TEXT_ROWS_PER_CARD = 33;
/** `EMBED_DEBOUNCE_MS`: how long an edited card waits before it is embedded. */
const EMBED_DEBOUNCE_MS = 30_000;

/** Rows of `table` whose `column` is `value`, oldest first. */
const rowsWhere = <D>(
  ctx: WriteContext,
  table: SQLiteTable,
  where: ReturnType<typeof eq>,
  limit: number
): (D & { _id: string })[] =>
  ctx.docs.decode<D & { _id: string }>(
    table,
    ctx.docs
      .select(table)
      .where(where)
      .orderBy(asc((table as typeof linkChecks).creationTime))
      .limit(limit)
      .values()
  );

const uniqueRow = <D>(
  ctx: WriteContext,
  table: SQLiteTable,
  where: ReturnType<typeof eq>
): (D & { _id: string }) | null => {
  const rows = rowsWhere<D>(ctx, table, where, 2);
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

/** `deleteCardTextRows`: a document's, article's and transcript's text. */
export const deleteCardTextRows = (ctx: WriteContext, cardId: string) => {
  for (const row of rowsWhere(
    ctx,
    cardTextContents,
    eq(cardTextContents.cardId, cardId),
    MAX_TEXT_ROWS_PER_CARD
  )) {
    ctx.docs.delete(cardTextContents, row._id);
  }
};

/** The article's text row (`getArticleTextRow`). */
export const deleteArticleTextRow = (ctx: WriteContext, cardId: string) => {
  const row = rowsWhere<Doc<"cardTextContents">>(
    ctx,
    cardTextContents,
    eq(cardTextContents.cardId, cardId),
    MAX_TEXT_ROWS_PER_CARD
  ).find((text) => text.kind === "article");
  if (row) {
    ctx.docs.delete(cardTextContents, row._id);
  }
};

/** `deleteLinkCheckRows`. */
export const deleteLinkCheckRows = (ctx: WriteContext, cardId: string) => {
  const row = uniqueRow(ctx, linkChecks, eq(linkChecks.cardId, cardId));
  if (row) {
    ctx.docs.delete(linkChecks, row._id);
  }
};

/** `deleteLinkedPdfRowsAsLink`: the PDF this link saved, unless it is done. */
export const deleteLinkedPdfRowsAsLink = (
  ctx: WriteContext,
  cardId: string
) => {
  const row = uniqueRow<Doc<"linkedPdfs">>(
    ctx,
    linkedPdfs,
    eq(linkedPdfs.sourceCardId, cardId)
  );
  if (!row) {
    return;
  }
  if (row.status !== "done") {
    queueObjectDeletion(ctx, row.fileKey);
  }
  ctx.docs.delete(linkedPdfs, row._id);
};

/** `deleteLinkedPdfRowsAsDocument`: the row that made this PDF's card. */
export const deleteLinkedPdfRowsAsDocument = (
  ctx: WriteContext,
  cardId: string
) => {
  const row = uniqueRow(ctx, linkedPdfs, eq(linkedPdfs.cardId, cardId));
  if (row) {
    ctx.docs.delete(linkedPdfs, row._id);
  }
};

/** `deleteCardHighlightRows`. */
export const deleteCardHighlightRows = (ctx: WriteContext, cardId: string) => {
  for (const row of ctx.docs.decode<Doc<"highlights">>(
    highlights,
    ctx.docs
      .select(highlights)
      .where(eq(highlights.cardId, cardId))
      .orderBy(asc(highlights.createdAt), asc(highlights.creationTime))
      .limit(MAX_HIGHLIGHTS_PER_CARD * 2)
      .values()
  )) {
    ctx.docs.delete(highlights, row._id);
  }
};

const embeddingRow = (ctx: WriteContext, cardId: string) =>
  uniqueRow<Doc<"cardEmbeddings">>(
    ctx,
    cardEmbeddings,
    eq(cardEmbeddings.cardId, cardId)
  );

/**
 * `markCardForEmbedding`: the card is due to be embedded once edits settle.
 * The ledger row is the record: the vault's embedding job (src/background/embeddings.ts) claims due rows,
 * where Convex schedules `embedDue` beside it.
 */
export const markCardForEmbedding = (
  ctx: WriteContext,
  cardId: string,
  userId: string
) => {
  const row = embeddingRow(ctx, cardId);
  if (row?.pendingVectorDeleteAt !== undefined) {
    return;
  }
  const dueAt = ctx.now + EMBED_DEBOUNCE_MS;
  if (row) {
    ctx.docs.patch(cardEmbeddings, row._id, {
      attempts: undefined,
      dueAt,
      lastError: undefined,
    });
  } else {
    ctx.docs.insert(cardEmbeddings, { cardId, dueAt, userId });
  }
};

/**
 * `tombstoneCardEmbedding`: a deleted card's vector is due to be deleted
 * (the embedding job deletes it; Convex schedules `deleteVectors`). A card never
 * embedded just loses its row.
 */
export const tombstoneCardEmbedding = (ctx: WriteContext, cardId: string) => {
  const row = embeddingRow(ctx, cardId);
  if (!row || row.pendingVectorDeleteAt !== undefined) {
    return;
  }
  if (row.shard === undefined) {
    ctx.docs.delete(cardEmbeddings, row._id);
    return;
  }
  ctx.docs.patch(cardEmbeddings, row._id, {
    dueAt: undefined,
    pendingVectorDeleteAt: ctx.now,
  });
};

/** The fields `buildEmbeddingText` reads (`embedding/text.ts`). */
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

/** `EMBEDDING_INPUT_FIELDS`: every card field an embedding depends on. */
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

/** `embeddingInputsChanged`. */
export const embeddingInputsChanged = (
  previous: CardDoc,
  card: CardDoc
): boolean =>
  EMBEDDING_INPUT_FIELDS.some(
    (field) =>
      JSON.stringify(embeddingInputOf(previous, field)) !==
      JSON.stringify(embeddingInputOf(card, field))
  );
