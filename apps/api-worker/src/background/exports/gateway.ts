import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/shared/highlights/constants";
import type { Doc } from "@teak/shared/model";
import { and, asc, desc, eq, lt, or } from "drizzle-orm";
import { z } from "zod";
import { documentId } from "../../reads/appApi";
import { readLiveFolders } from "../../reads/library/folders";
import { decodePageCursor, encodePageCursor } from "../../reads/pagination";
import { cards, exportJobs, highlights } from "../../vault/schema";
import type { WriteContext } from "../../writes/context";
import { type GatewayFunctions, gateway } from "../gateway";
import {
  buildArtifactKey,
  completeExportJob,
  EXPORT_FAILURE_CLASSES,
  EXPORT_STATUS,
  failExportJob,
  readExportJob,
} from "./jobs";

// What the export Workflow calls while it runs (`dataExport.ts`'s internal
// functions in `WORKFLOW_RPC_FUNCTIONS`): marking the job running, a page
// of its cards at a time, the cards and their highlights in batches, the
// folder names, progress, a cancel check, and the end.

type CardDoc = Doc<"cards">;
type HighlightDoc = Doc<"highlights">;

/** `MAX_EXPORT_CARDS_PER_READ`. */
const MAX_EXPORT_CARDS_PER_READ = 200;
/**
 * `EXPORT_HIGHLIGHT_READ_UNITS`: highlight text one read gathers before it
 * stops, in UTF-16 units.
 */
const EXPORT_HIGHLIGHT_READ_UNITS = 2_000_000;

const isActiveCard = (card: { isDeleted?: boolean }) => card.isDeleted !== true;

/** Drops the fields a document doesn't have, as wire JSON leaves them out. */
const defined = <T extends Record<string, unknown>>(row: T): T =>
  Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined)
  ) as T;

/** `toExportCardRow`, with `hasHighlights` when it is set. */
const exportCardRow = (card: CardDoc) =>
  defined({
    _id: card._id,
    type: card.type,
    content: card.content,
    url: card.url,
    sourceUrl: card.sourceUrl,
    sourceTitle: card.sourceTitle,
    notes: card.notes,
    tags: card.tags,
    isFavorited: card.isFavorited,
    pinPosition: card.pinPosition,
    fileKey: card.type === "text" ? undefined : card.fileKey,
    fileMetadata: card.type === "text" ? undefined : card.fileMetadata,
    colors: card.colors,
    aiTags: card.aiTags,
    aiSummary: card.aiSummary,
    aiLanguage: card.aiLanguage,
    metadataTitle: card.metadataTitle,
    isArchived: card.isArchived,
    completedAt: card.completedAt,
    isHidden: card.isHidden,
    folderIds: card.folderIds,
    createdAt: card.createdAt,
    savedAt: card.savedAt,
    updatedAt: card.updatedAt,
    ...(card.hasHighlights ? { hasHighlights: true as const } : {}),
  });

const readCard = (ctx: WriteContext, cardId: string) =>
  ctx.docs.get<CardDoc>(cards, cardId);

/** Where a snapshot page stopped: the last card in `by_created` order. */
interface SnapshotPosition {
  createdAt: number;
  creationTime: number;
  id: string;
}

const isSnapshotPosition = (value: unknown): value is SnapshotPosition => {
  const position = value as Partial<SnapshotPosition> | null;
  return (
    typeof position?.createdAt === "number" &&
    typeof position.creationTime === "number" &&
    typeof position.id === "string"
  );
};

/**
 * `getExportSnapshotPage`: one page of the account's cards, newest first,
 * with the IDs of those outside Trash and the bytes of their files.
 */
const snapshotPage = (
  ctx: WriteContext,
  {
    cursor,
    jobId,
    numItems,
  }: { cursor: string | null; jobId: string; numItems: number }
) => {
  if (!readExportJob(ctx, jobId)) {
    throw new Error("Export job not found");
  }
  const from = decodePageCursor(cursor, isSnapshotPosition);
  const rows =
    from === "end"
      ? []
      : ctx.docs.decode<CardDoc>(
          cards,
          ctx.docs
            .select(cards)
            .where(
              from
                ? or(
                    lt(cards.createdAt, from.createdAt),
                    and(
                      eq(cards.createdAt, from.createdAt),
                      lt(cards.creationTime, from.creationTime)
                    ),
                    and(
                      eq(cards.createdAt, from.createdAt),
                      eq(cards.creationTime, from.creationTime),
                      lt(cards.id, from.id)
                    )
                  )
                : undefined
            )
            .orderBy(
              desc(cards.createdAt),
              desc(cards.creationTime),
              desc(cards.id)
            )
            .limit(Math.max(1, Math.floor(numItems)) + 1)
            .values()
        );
  const page = rows.slice(0, Math.max(1, Math.floor(numItems)));
  const isDone = rows.length <= page.length;
  const cardIds: string[] = [];
  let addedBytes = 0;
  for (const card of page) {
    if (!isActiveCard(card)) {
      continue;
    }
    cardIds.push(card._id);
    addedBytes += card.type === "text" ? 0 : (card.fileMetadata?.fileSize ?? 0);
  }
  const last = page.at(-1);
  return {
    cursor:
      isDone || !last
        ? null
        : encodePageCursor({
            createdAt: last.createdAt,
            creationTime: last._creationTime,
            id: last._id,
          }),
    isDone,
    cardIds,
    addedBytes,
  };
};

const cardBatch = z.strictObject({
  jobId: documentId(),
  cardIds: z.array(documentId()),
});

/** `loadCardHighlights`: a card's highlights, oldest first. */
const loadCardHighlights = (ctx: WriteContext, cardId: string) =>
  ctx.docs.decode<HighlightDoc>(
    highlights,
    ctx.docs
      .select(highlights)
      .where(eq(highlights.cardId, cardId))
      .orderBy(asc(highlights.createdAt), asc(highlights.creationTime))
      .limit(MAX_HIGHLIGHTS_PER_CARD * 2)
      .values()
  );

/**
 * `getExportHighlights`: the highlights of a batch of cards, stopping once
 * the text read passes its budget; `read` says how many cards it covered.
 */
const exportHighlights = (
  ctx: WriteContext,
  { cardIds, jobId }: { cardIds: string[]; jobId: string }
) => {
  if (cardIds.length > MAX_EXPORT_CARDS_PER_READ) {
    throw new Error("Too many cards in one read");
  }
  const job = readExportJob(ctx, jobId);
  const found: {
    cardId: string;
    highlights: {
      anchored: boolean;
      createdAt: number;
      note?: string;
      quote: string;
    }[];
  }[] = [];
  let read = 0;
  let units = 0;
  for (const cardId of cardIds) {
    if (read > 0 && units >= EXPORT_HIGHLIGHT_READ_UNITS) {
      break;
    }
    read += 1;
    const card = job ? readCard(ctx, cardId) : null;
    if (
      !(
        card?.hasHighlights &&
        card.userId === job?.userId &&
        isActiveCard(card)
      )
    ) {
      continue;
    }
    const rows = loadCardHighlights(ctx, card._id).map((row) => {
      units += row.quote.length + (row.note?.length ?? 0);
      return {
        quote: row.quote,
        ...(row.note ? { note: row.note } : {}),
        createdAt: row.createdAt,
        anchored: row.unanchored !== true,
      };
    });
    if (rows.length > 0) {
      found.push({ cardId, highlights: rows });
    }
  }
  return { cards: found, read };
};

const jobArgs = z.strictObject({ jobId: documentId() });

export const EXPORT_GATEWAY: GatewayFunctions = {
  "dataExport:markRunning": gateway.mutation(
    z.strictObject({ jobId: documentId(), workflowId: z.string().optional() }),
    (ctx, { jobId, workflowId }, artifactKey: string) => {
      const job = readExportJob(ctx, jobId);
      if (
        !job ||
        job.cancelRequested ||
        job.status === EXPORT_STATUS.CANCELED
      ) {
        return { canceled: true };
      }
      ctx.docs.patch(exportJobs, jobId, {
        status: EXPORT_STATUS.RUNNING,
        startedAt: ctx.now,
        updatedAt: ctx.now,
        ...(workflowId ? { workflowId } : {}),
      });
      return { canceled: false, artifactKey };
    },
    // The key hashes the owner's ID, which needs the async digest.
    {
      prepare: (bg, { jobId }) =>
        buildArtifactKey(bg.env, bg.teakUserId, jobId, bg.now()),
    }
  ),

  "dataExport:recordExportProgress": gateway.mutation(
    z.strictObject({
      jobId: documentId(),
      processedCount: z.number().optional(),
      stage: z.enum(["snapshotting", "archiving"]).optional(),
    }),
    (ctx, { jobId, processedCount, stage }) => {
      if (!readExportJob(ctx, jobId)) {
        return null;
      }
      ctx.docs.patch(exportJobs, jobId, {
        updatedAt: ctx.now,
        ...(processedCount === undefined ? {} : { processedCount }),
        ...(stage === undefined ? {} : { stage }),
      });
      return null;
    }
  ),

  "dataExport:getExportSnapshotPage": gateway.query(
    z.strictObject({
      jobId: documentId(),
      cursor: z.string().nullable(),
      numItems: z.number(),
    }),
    snapshotPage
  ),

  "dataExport:getExportCardsByIds": gateway.query(
    cardBatch,
    (ctx, { cardIds, jobId }) => {
      if (cardIds.length > MAX_EXPORT_CARDS_PER_READ) {
        throw new Error("Too many cards in one read");
      }
      const job = readExportJob(ctx, jobId);
      if (!job) {
        return [];
      }
      return cardIds.flatMap((cardId) => {
        const card = readCard(ctx, cardId);
        return card && card.userId === job.userId && isActiveCard(card)
          ? [exportCardRow(card)]
          : [];
      });
    }
  ),

  "dataExport:getExportHighlights": gateway.query(cardBatch, exportHighlights),

  "dataExport:getExportFolderNames": gateway.query(jobArgs, (ctx, { jobId }) =>
    readExportJob(ctx, jobId)
      ? readLiveFolders(ctx).map((folder) => ({
          id: folder._id,
          name: folder.name,
        }))
      : []
  ),

  "dataExport:completeExport": gateway.mutation(
    z.strictObject({
      jobId: documentId(),
      artifactKey: z.string(),
      artifactBytes: z.number(),
      cardCount: z.number(),
      filesIncluded: z.number(),
      filesOmitted: z.number(),
    }),
    completeExportJob
  ),

  "dataExport:failExport": gateway.mutation(
    z.strictObject({
      jobId: documentId(),
      failureClass: z.enum(EXPORT_FAILURE_CLASSES),
    }),
    (ctx, { failureClass, jobId }) => {
      failExportJob(ctx, jobId, failureClass);
      return null;
    }
  ),

  "dataExport:isCancelRequested": gateway.query(jobArgs, (ctx, { jobId }) => {
    const job = readExportJob(ctx, jobId);
    return Boolean(
      !job || job.cancelRequested || job.status === EXPORT_STATUS.CANCELED
    );
  }),
};
