import { articleSkipReason } from "@teak/shared/article";
import {
  CARD_RUN_STAGES,
  type CardProcessingParams,
} from "@teak/shared/files/cardProcessing";
import type { Doc } from "@teak/shared/model";
import { pageArchiveSkipReason } from "@teak/shared/pageArchive";
import {
  mergeProcessingStages,
  stagePending,
} from "@teak/shared/processingStatus";
import { and, desc, eq, lt } from "drizzle-orm";
import {
  type DispatchRow,
  registerDispatchKind,
} from "../../../backend/background/dispatch";
import { cards, workflowDispatches } from "../../../backend/vault/schema";
import { patchCard } from "../../../backend/writes/cards/cardWrites";
import type { WriteContext } from "../../../backend/writes/context";
import { applyAutoFileRulesToCard } from "../../../backend/writes/folders/autoFile";
import { queueCardProcessing } from "../../../backend/writes/outbox";
import {
  initializeCardProcessingState,
  markUnfinishedCardStagesFailed,
} from "./lifecycle";

// How a card's processing run is sent and settled: a reset starts its card over
// as it is sent, a run that dies fails its unfinished stages, and a run that
// ends files its card when AI left it untagged and starts the saved copy a
// page sent meanwhile asks for.

type CardDoc = Doc<"cards">;

const paramsOf = (row: DispatchRow) => row.params as CardProcessingParams;

const cardOf = (ctx: WriteContext, row: DispatchRow) =>
  row.cardId ? ctx.docs.get<CardDoc>(cards, row.cardId) : null;

/** Earlier runs of the same card the Worker may still be running. */
const previousSentInstances = (ctx: WriteContext, row: DispatchRow) =>
  ctx.docs
    .decode<DispatchRow>(
      workflowDispatches,
      ctx.docs
        .select(workflowDispatches)
        .where(
          and(
            eq(workflowDispatches.key, row.key),
            lt(workflowDispatches.createdAt, row.createdAt + 1)
          )
        )
        .orderBy(desc(workflowDispatches.createdAt))
        .limit(20)
        .values()
    )
    .filter(
      (other) =>
        other._id !== row._id &&
        other.state === "sent" &&
        other.instanceId !== undefined
    )
    .map((other) => other.instanceId as string);

/**
 * `takeSnapshotWaitingAfterRun`: a page the extension sent while a run was
 * going gets its saved copy once that run ends, when the run didn't make the
 * copy from it. An archive-only run gets one too when the page came after it
 * was sent. Answers the card to queue an archive-only run for, its archive
 * and article stages set back to pending.
 */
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
  // An archive-only run already tried every page that came before it was
  // sent; only one that came later gets another run.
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

/**
 * `failCardRun`: a run that died fails its unfinished stages. A link whose
 * run ended before its last step still gets its saved copy, or the article
 * in a copy it didn't reach, from a run of its own. A narrowed run that
 * fails just fails its stages.
 */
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

/**
 * `fileCardWithoutAiTags`: folder rules run when a card's AI tags are
 * written (`updateCardAI`). A card whose run ended without them is filed
 * here with what it has; one waiting on the AI backfill isn't.
 */
const fileCardWithoutAiTags = (ctx: WriteContext, row: DispatchRow) => {
  const params = paramsOf(row);
  if (params.archiveOnly === true || params.articleOnly === true) {
    return;
  }
  const card = cardOf(ctx, row);
  if (
    !card ||
    card.isDeleted === true ||
    // A failed run may have queued an archive or article run after it,
    // which moves the revision on but leaves AI as it was.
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
