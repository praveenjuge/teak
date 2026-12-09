import { RpcTarget } from "cloudflare:workers";
import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/shared/highlights/constants";
import type { Doc } from "@teak/shared/model";
import { and, asc, desc, eq, lt, or } from "drizzle-orm";
import { inVault, type VaultCall } from "../../../backend/background/vaultCall";
import { readLiveFolders } from "../../../backend/reads/library/folders";
import {
  decodePageCursor,
  encodePageCursor,
} from "../../../backend/reads/pagination";
import { cards, exportJobs, highlights } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import { registerObjectInVault } from "../../cardProcessing/vault/ownership";
import {
  buildArtifactKey,
  completeExportJob,
  EXPORT_STATUS,
  type ExportFailureClass,
  failExportJob,
  readExportJob,
} from "./jobs";

// What the export Workflow calls while it runs (`dataExport.ts`'s internal
// functions): marking the job running, a page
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
    if (!(card?.hasHighlights && isActiveCard(card))) {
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

const isCanceled = (ctx: WriteContext, jobId: string) => {
  const job = readExportJob(ctx, jobId);
  return Boolean(
    !job || job.cancelRequested || job.status === EXPORT_STATUS.CANCELED
  );
};

/** The vault's methods the export Workflow calls, for one account's run. */
export class ExportVault extends RpcTarget {
  readonly #call: VaultCall;

  constructor(call: VaultCall) {
    super();
    this.#call = call;
  }

  /** Marks the job running; the artifact's key hashes the owner's ID. */
  markExportRunning({
    jobId,
    workflowId,
  }: {
    jobId: string;
    workflowId?: string;
  }) {
    return inVault(
      this.#call,
      (ctx, artifactKey: string) => {
        if (isCanceled(ctx, jobId)) {
          return { canceled: true as const };
        }
        ctx.docs.patch(exportJobs, jobId, {
          status: EXPORT_STATUS.RUNNING,
          startedAt: ctx.now,
          updatedAt: ctx.now,
          ...(workflowId ? { workflowId } : {}),
        });
        return { canceled: false as const, artifactKey };
      },
      {
        prepare: (bg) =>
          buildArtifactKey(bg.env, bg.teakUserId, jobId, bg.now()),
      }
    );
  }

  recordExportProgress({
    jobId,
    processedCount,
    stage,
  }: {
    jobId: string;
    processedCount?: number;
    stage?: "snapshotting" | "archiving";
  }) {
    return inVault(this.#call, (ctx) => {
      if (!readExportJob(ctx, jobId)) {
        return null;
      }
      ctx.docs.patch(exportJobs, jobId, {
        updatedAt: ctx.now,
        ...(processedCount === undefined ? {} : { processedCount }),
        ...(stage === undefined ? {} : { stage }),
      });
      return null;
    });
  }

  getExportSnapshotPage(args: {
    cursor: string | null;
    jobId: string;
    numItems: number;
  }) {
    return inVault(this.#call, (ctx) => snapshotPage(ctx, args));
  }

  getExportCardsByIds({
    cardIds,
    jobId,
  }: {
    cardIds: string[];
    jobId: string;
  }) {
    return inVault(this.#call, (ctx) => {
      if (cardIds.length > MAX_EXPORT_CARDS_PER_READ) {
        throw new Error("Too many cards in one read");
      }
      if (!readExportJob(ctx, jobId)) {
        return [];
      }
      return cardIds.flatMap((cardId) => {
        const card = readCard(ctx, cardId);
        return card && isActiveCard(card) ? [exportCardRow(card)] : [];
      });
    });
  }

  getExportHighlights(args: { cardIds: string[]; jobId: string }) {
    return inVault(this.#call, (ctx) => exportHighlights(ctx, args));
  }

  getExportFolderNames({ jobId }: { jobId: string }) {
    return inVault(this.#call, (ctx) =>
      readExportJob(ctx, jobId)
        ? readLiveFolders(ctx).map((folder) => ({
            id: folder._id,
            name: folder.name,
          }))
        : []
    );
  }

  completeExport(args: Parameters<typeof completeExportJob>[1]) {
    return inVault(this.#call, (ctx) => completeExportJob(ctx, args));
  }

  failExport({
    failureClass,
    jobId,
  }: {
    failureClass: ExportFailureClass;
    jobId: string;
  }) {
    return inVault(this.#call, (ctx) => {
      failExportJob(ctx, jobId, failureClass);
      return null;
    });
  }

  registerObject(args: { exportJobId?: string; key: string; userId: string }) {
    return registerObjectInVault(this.#call, args);
  }

  isCancelRequested({ jobId }: { jobId: string }) {
    return inVault(this.#call, (ctx) => isCanceled(ctx, jobId));
  }
}
