import type { Doc } from "@teak/api/appApi/model";
import { articleSkipReason } from "@teak/shared/article";
import {
  CARD_RUN_STAGES,
  type CardProcessingParams,
} from "@teak/shared/files/cardProcessing";
import { pageArchiveSkipReason } from "@teak/shared/pageArchive";
import {
  mergeProcessingStages,
  stagePending,
} from "@teak/shared/processingStatus";
import {
  type DispatchRow,
  registerDispatchKind,
} from "../../../backend/background/dispatch";
import { patchCard } from "../../../backend/cards/cardWrites";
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

const cardOf = (ctx: WriteContext, row: DispatchRow) =>
  row.cardId ? ctx.docs.get<CardDoc>(cards, row.cardId) : null;

const previousSentInstances = (ctx: WriteContext, row: DispatchRow) =>
  ctx.docs
    .all<DispatchRow>(
      workflowDispatches,
      ctx.docs
        .sql`WHERE key = ${row.key} AND created_at < ${row.createdAt + 1} ORDER BY created_at DESC LIMIT 20`
    )
    .filter(
      (other) =>
        other._id !== row._id &&
        other.state === "sent" &&
        other.instanceId !== undefined
    )
    .map((other) => other.instanceId as string);

const takeSnapshotWaitingAfterRun = (
  ctx: WriteContext,
  row: DispatchRow
): string | null => {
  const card = cardOf(ctx, row);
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
    (card.pendingPageSnapshotAt ?? 0) <= (row.sentAt ?? row._creationTime)
  ) {
    return null;
  }
  patchCard(ctx, card._id, {
    processingStatus: mergeProcessingStages(card.processingStatus, {
      archive: stagePending(),
      article: stagePending(),
    }),
  });
  return card._id;
};

const failCardRun = (ctx: WriteContext, row: DispatchRow, error: string) => {
  const params = paramsOf(row);
  const card = cardOf(ctx, row);
  if (!card || (card.processingRev ?? 0) !== row.rev) {
    return;
  }
  const refresh = params.refresh === true;
  const narrowed = params.archiveOnly === true || params.articleOnly === true;
  const archiveSeparately =
    !narrowed && pageArchiveSkipReason(card, { refresh }) === null;
  const articleSeparately =
    !(narrowed || archiveSeparately) &&
    articleSkipReason(card, { refresh }) === null;
  markUnfinishedCardStagesFailed(
    ctx,
    {
      cardId: card._id,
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
    queueCardProcessing(ctx, card._id, {
      ...(archiveSeparately ? { archiveOnly: true } : { articleOnly: true }),
      ...(refresh ? { refresh: true } : {}),
    });
  }
};

const fileCardWithoutAiTags = (ctx: WriteContext, row: DispatchRow) => {
  const params = paramsOf(row);
  if (params.archiveOnly === true || params.articleOnly === true) {
    return;
  }
  const card = cardOf(ctx, row);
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
    applyAutoFileRulesToCard(ctx, card._id);
  }
};

registerDispatchKind("cardProcessing", {
  delivery: "workflow",
  onFailure: failCardRun,
  onRunEnded: (ctx, row, status) => {
    if (status === "complete") {
      const waiting = takeSnapshotWaitingAfterRun(ctx, row);
      if (waiting) {
        queueCardProcessing(ctx, waiting, { archiveOnly: true });
      }
    }
    fileCardWithoutAiTags(ctx, row);
  },
  // A run a newer save superseded, or whose card is gone, never starts.
  prepare: (ctx, row) => {
    const card = ctx.docs.get<CardDoc>(cards, paramsOf(row).cardId);
    if (!card || (card.processingRev ?? 0) !== row.rev) {
      return { skip: card ? "superseded" : "card_missing" };
    }
    if (row.reset) {
      initializeCardProcessingState(ctx, card._id, {
        refresh: paramsOf(row).refresh === true,
      });
    }
    return { terminate: previousSentInstances(ctx, row) };
  },
  staleAfterMs: 60 * 60 * 1000,
  workflow: "card-processing",
});
