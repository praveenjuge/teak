import { RpcTarget } from "cloudflare:workers";
import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/shared/highlights/constants";
import { Effect } from "effect";
import { inVault, type VaultCall } from "../../../backend/background/vaultCall";
import type { Doc } from "../../../backend/documents/model";
import { readLiveFolders } from "../../../backend/folders/queries";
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

type CardDoc = Doc<"cards">;
type HighlightDoc = Doc<"highlights">;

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

const exportCardRow = (card: CardDoc) =>
  defined({
    id: card.id,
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

const snapshotPage = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    cursor,
    jobId,
    numItems,
  }: { cursor: string | null; jobId: string; numItems: number }
) {
  if (!(yield* readExportJob(ctx, jobId))) {
    return yield* Effect.die(new Error("Export job not found"));
  }
  const from = yield* decodePageCursor(cursor, isSnapshotPosition);
  const rows =
    from === "end"
      ? []
      : yield* ctx.docs.all<CardDoc>(
          cards,
          ctx.docs
            .sql`${from ? ctx.docs.sql`WHERE (created_at < ${from.createdAt} OR created_at = ${from.createdAt} AND creation_time < ${from.creationTime} OR created_at = ${from.createdAt} AND creation_time = ${from.creationTime} AND id < ${from.id})` : ctx.docs.sql``} ORDER BY created_at DESC, creation_time DESC, id DESC LIMIT ${Math.max(1, Math.floor(numItems)) + 1}`
        );
  const page = rows.slice(0, Math.max(1, Math.floor(numItems)));
  const isDone = rows.length <= page.length;
  const cardIds: string[] = [];
  let addedBytes = 0;
  for (const card of page) {
    if (!isActiveCard(card)) {
      continue;
    }
    cardIds.push(card.id);
    addedBytes += card.type === "text" ? 0 : (card.fileMetadata?.fileSize ?? 0);
  }
  const last = page.at(-1);
  return {
    cursor:
      isDone || !last
        ? null
        : encodePageCursor({
            createdAt: last.createdAt,
            creationTime: last.creationTime,
            id: last.id,
          }),
    isDone,
    cardIds,
    addedBytes,
  };
});

const loadCardHighlights = (ctx: WriteContext, cardId: string) =>
  ctx.docs.all<HighlightDoc>(
    highlights,
    ctx.docs
      .sql`WHERE card_id = ${cardId} ORDER BY created_at, creation_time LIMIT ${MAX_HIGHLIGHTS_PER_CARD * 2}`
  );

const exportHighlights = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardIds, jobId }: { cardIds: string[]; jobId: string }
) {
  if (cardIds.length > MAX_EXPORT_CARDS_PER_READ) {
    return yield* Effect.die(new Error("Too many cards in one read"));
  }
  const job = yield* readExportJob(ctx, jobId);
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
    const card = job ? yield* readCard(ctx, cardId) : null;
    if (!(card?.hasHighlights && isActiveCard(card))) {
      continue;
    }
    const rows = (yield* loadCardHighlights(ctx, card.id)).map((row) => {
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
});

const isCanceled = Effect.fnUntraced(function* (
  ctx: WriteContext,
  jobId: string
) {
  const job = yield* readExportJob(ctx, jobId);
  return Boolean(
    !job || job.cancelRequested || job.status === EXPORT_STATUS.CANCELED
  );
});

export class ExportVault extends RpcTarget {
  readonly #call: VaultCall;

  constructor(call: VaultCall) {
    super();
    this.#call = call;
  }

  markExportRunning({
    jobId,
    workflowId,
  }: {
    jobId: string;
    workflowId?: string;
  }) {
    return inVault(
      this.#call,
      Effect.fnUntraced(function* (ctx: WriteContext, artifactKey: string) {
        if (yield* isCanceled(ctx, jobId)) {
          return { canceled: true as const };
        }
        yield* ctx.docs.patch(exportJobs, jobId, {
          status: EXPORT_STATUS.RUNNING,
          startedAt: ctx.now,
          updatedAt: ctx.now,
          ...(workflowId ? { workflowId } : {}),
        });
        return { canceled: false as const, artifactKey };
      }),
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
    return inVault(
      this.#call,
      Effect.fnUntraced(function* (ctx: WriteContext) {
        if (!(yield* readExportJob(ctx, jobId))) {
          return null;
        }
        yield* ctx.docs.patch(exportJobs, jobId, {
          updatedAt: ctx.now,
          ...(processedCount === undefined ? {} : { processedCount }),
          ...(stage === undefined ? {} : { stage }),
        });
        return null;
      })
    );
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
    return inVault(
      this.#call,
      Effect.fnUntraced(function* (ctx) {
        if (cardIds.length > MAX_EXPORT_CARDS_PER_READ) {
          return yield* Effect.die(new Error("Too many cards in one read"));
        }
        if (!(yield* readExportJob(ctx, jobId))) {
          return [];
        }
        return yield* Effect.map(
          Effect.forEach(
            cardIds,
            Effect.fnUntraced(function* (cardId) {
              const card = yield* readCard(ctx, cardId);
              return card && isActiveCard(card) ? [exportCardRow(card)] : [];
            })
          ),
          (found) => found.flat()
        );
      })
    );
  }

  getExportHighlights(args: { cardIds: string[]; jobId: string }) {
    return inVault(this.#call, (ctx) => exportHighlights(ctx, args));
  }

  getExportFolderNames({ jobId }: { jobId: string }) {
    return inVault(
      this.#call,
      Effect.fnUntraced(function* (ctx) {
        return (yield* readExportJob(ctx, jobId))
          ? (yield* readLiveFolders(ctx)).map((folder) => ({
              id: folder.id,
              name: folder.name,
            }))
          : [];
      })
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
    return inVault(
      this.#call,
      Effect.fnUntraced(function* (ctx) {
        yield* failExportJob(ctx, jobId, failureClass);
        return null;
      })
    );
  }

  registerObject(args: { exportJobId?: string; key: string; userId: string }) {
    return registerObjectInVault(this.#call, args);
  }

  isCancelRequested({ jobId }: { jobId: string }) {
    return inVault(this.#call, (ctx) => isCanceled(ctx, jobId));
  }
}
