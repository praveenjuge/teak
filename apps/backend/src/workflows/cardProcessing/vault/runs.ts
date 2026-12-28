import { articleSkipReason } from "@teak/shared/text/article";
import {
  CARD_RUN_STAGES,
  type CardProcessingParams,
} from "@teak/shared/files/cardProcessing";
import { pageArchiveSkipReason } from "@teak/shared/cards/pageArchive";
import {
  FILE_UNREADABLE,
  isFileUnreadable,
  mergeProcessingStages,
  stagePending,
} from "@teak/shared/cards/processingStatus";
import { Effect } from "effect";
import {
  type DispatchRow,
  registerDispatchKind,
} from "../../../backend/background/dispatch";
import { patchCard } from "../../../backend/cards/cardWrites";
import type { Doc } from "../../../backend/documents/model";
import { applyAutoFileRulesToCard } from "../../../backend/folders/autoFile";
import { cards, workflowDispatches } from "../../../backend/vault/schema";
import type { WriteContext } from "../../../backend/writes/context";
import { queueCardProcessing } from "../../../backend/writes/outbox";
import {
  initializeCardProcessingState,
  markUnfinishedCardStagesFailed,
} from "./lifecycle";

type CardDoc = Doc<"cards">;

const paramsOf = (row: DispatchRow) => row.params as CardProcessingParams;

const cardOf = Effect.fnUntraced(function* (
  ctx: WriteContext,
  row: DispatchRow
) {
  return row.cardId ? yield* ctx.docs.get<CardDoc>(cards, row.cardId) : null;
});

const previousSentInstances = Effect.fnUntraced(function* (
  ctx: WriteContext,
  row: DispatchRow
) {
  return (yield* ctx.docs.all<DispatchRow>(
    workflowDispatches,
    ctx.docs
      .sql`WHERE key = ${row.key} AND created_at < ${row.createdAt + 1} ORDER BY created_at DESC LIMIT 20`
  ))
    .filter(
      (other) =>
        other.id !== row.id &&
        other.state === "sent" &&
        other.instanceId !== undefined
    )
    .map((other) => other.instanceId as string);
});

const takeSnapshotWaitingAfterRun = Effect.fnUntraced(function* (
  ctx: WriteContext,
  row: DispatchRow
): Effect.fn.Return<string | null> {
  const card = yield* cardOf(ctx, row);
  if (
    !card ||
    (card.processingRev ?? 0) !== row.rev ||
    card.pendingPageSnapshotKey === undefined ||
    pageArchiveSkipReason(card) !== null
  ) {
    return null;
  }
  if (
    paramsOf(row).archiveOnly === true &&
    (card.pendingPageSnapshotAt ?? 0) <= (row.sentAt ?? row.creationTime)
  ) {
    return null;
  }
  yield* patchCard(ctx, card.id, {
    processingStatus: mergeProcessingStages(card.processingStatus, {
      archive: stagePending(),
      article: stagePending(),
    }),
  });
  return card.id;
});

const failCardRun = Effect.fnUntraced(function* (
  ctx: WriteContext,
  row: DispatchRow,
  error: string
) {
  const params = paramsOf(row);
  const card = yield* cardOf(ctx, row);
  if (!card || (card.processingRev ?? 0) !== row.rev) {
    return;
  }
  const refresh = params.refresh === true;
  const narrowed =
    params.archiveOnly === true ||
    params.articleOnly === true ||
    params.metadataOnly === true;
  const archiveSeparately =
    !narrowed && pageArchiveSkipReason(card, { refresh }) === null;
  const articleSeparately =
    !(narrowed || archiveSeparately) &&
    articleSkipReason(card, { refresh }) === null;
  yield* markUnfinishedCardStagesFailed(
    ctx,
    {
      cardId: card.id,
      stages: [
        ...CARD_RUN_STAGES,
        ...(archiveSeparately ? [] : (["archive"] as const)),
        ...(archiveSeparately || articleSeparately
          ? []
          : (["article"] as const)),
      ],
    },
    error
  );
  if (archiveSeparately || articleSeparately) {
    yield* queueCardProcessing(ctx, card.id, {
      ...(archiveSeparately ? { archiveOnly: true } : { articleOnly: true }),
      ...(refresh ? { refresh: true } : {}),
    });
  }
});

const fileCardWithoutAiTags = Effect.fnUntraced(function* (
  ctx: WriteContext,
  row: DispatchRow
) {
  const params = paramsOf(row);
  if (params.archiveOnly === true || params.articleOnly === true) {
    return;
  }
  const card = yield* cardOf(ctx, row);
  if (
    !card ||
    card.isDeleted === true ||
    (card.processingRev ?? 0) < (row.rev ?? 0) ||
    card.aiTags !== undefined
  ) {
    return;
  }
  const metadata = card.processingStatus?.metadata?.status;
  if (metadata !== "pending" && metadata !== "in_progress") {
    yield* applyAutoFileRulesToCard(ctx, card.id);
  }
});

registerDispatchKind("cardProcessing", {
  delivery: "workflow",
  onFailure: failCardRun,
  onRunEnded: Effect.fnUntraced(function* (ctx, row, status) {
    if (status === "complete") {
      const waiting = yield* takeSnapshotWaitingAfterRun(ctx, row);
      if (waiting) {
        yield* queueCardProcessing(ctx, waiting, { archiveOnly: true });
      }
    }
    yield* fileCardWithoutAiTags(ctx, row);
  }),
  // A run a newer save superseded, or whose card is gone, never starts.
  prepare: Effect.fnUntraced(function* (ctx, row) {
    const card = yield* ctx.docs.get<CardDoc>(cards, paramsOf(row).cardId);
    if (!card || (card.processingRev ?? 0) !== row.rev) {
      return { skip: card ? "superseded" : "card_missing" };
    }
    // Nothing to process, and a run would clear why the card has no file.
    if (isFileUnreadable(card.processingStatus)) {
      return { skip: FILE_UNREADABLE };
    }
    if (row.reset) {
      yield* initializeCardProcessingState(ctx, card.id, {
        refresh: paramsOf(row).refresh === true,
      });
    }
    return { terminate: yield* previousSentInstances(ctx, row) };
  }),
  quick: Effect.fnUntraced(function* (ctx, row) {
    const { archiveOnly, articleOnly, metadataOnly, refresh } = paramsOf(row);
    const card = yield* cardOf(ctx, row);
    return (
      !(archiveOnly || articleOnly || metadataOnly || refresh) &&
      card !== null &&
      (card.type === "text" || card.type === "quote") &&
      !(card.url || card.fileKey)
    );
  }),
  staleAfterMs: 60 * 60 * 1000,
  workflow: "card-processing",
});
