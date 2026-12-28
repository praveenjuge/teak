import { stageFailed } from "@teak/shared/cards/processingStatus";
import { Effect } from "effect";
import type { BackgroundContext } from "../../../backend/background/context";
import { patchCard } from "../../../backend/cards/cardWrites";
import { cardNeedsAiMetadata } from "../../../backend/cards/derived";
import type { Doc } from "../../../backend/documents/model";
import { cards } from "../../../backend/vault/schema";
import {
  and,
  asc,
  desc,
  eq,
  isNull,
  lt,
  orderBy,
  sql,
  whereClause,
} from "../../../backend/vault/sqlExpr";
import { vaultQuery } from "../../../backend/vault/vaultSql";
import type { WriteContext } from "../../../backend/writes/context";
import {
  isCardRunInFlight,
  pendingCardRuns,
  queueCardProcessing,
} from "../../../backend/writes/outbox";

// The AI backfill: cards whose AI output never came are claimed a batch at a
// time, each attempt counted, and each gets a card-processing run that does
// only the AI steps (`metadataOnly`), which waits while Workers AI is busy.
// A card that failed every attempt in a day gives up with no tags.

type CardDoc = Doc<"cards">;

const AI_BACKFILL_INTERVAL_HOURS = 6;
const AI_BACKFILL_RETRY_WINDOW_HOURS = 24;
const MAX_AI_BACKFILL_ATTEMPTS =
  AI_BACKFILL_RETRY_WINDOW_HOURS / AI_BACKFILL_INTERVAL_HOURS;
const AI_BACKFILL_BATCH_SIZE = 50;
const AI_BACKFILL_GRACE_MS = 5 * 60 * 1000;
/** Runs start this far apart, so a long backfill doesn't crowd Workers AI. */
const AI_BACKFILL_SPACING_MS = 5000;
const AI_BACKFILL_SCAN_LIMIT = 5 * AI_BACKFILL_BATCH_SIZE;

const findCardsMissingAi = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<string[]> {
  if (ctx.account.deleting) {
    return [];
  }
  const createdBefore = ctx.now - AI_BACKFILL_GRACE_MS;
  const found: string[] = [];
  const seen = new Set<string>();
  for (const deleted of [isNull(cards.isDeleted), eq(cards.isDeleted, false)]) {
    for (const order of [asc, desc]) {
      if (found.length >= AI_BACKFILL_BATCH_SIZE) {
        break;
      }
      const ids = yield* vaultQuery<{ id: string }>(
        ctx.vault,
        sql`SELECT id FROM ${cards} ${whereClause(
          and(
            eq(cards.aiPending, true),
            deleted,
            lt(cards.createdAt, createdBefore)
          )
        )} ${orderBy(order(cards.createdAt), order(cards.creationTime))} LIMIT ${AI_BACKFILL_SCAN_LIMIT / 2}`
      );
      for (const { id } of ids) {
        if (seen.has(id)) {
          break;
        }
        seen.add(id);
        found.push(id);
        if (found.length >= AI_BACKFILL_BATCH_SIZE) {
          break;
        }
      }
    }
  }
  return found;
});

const claimAiBackfillCard = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string
): Effect.fn.Return<"claimed" | "exhausted" | "skipped"> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (
    !card ||
    card.isDeleted === true ||
    !cardNeedsAiMetadata(card) ||
    ctx.account.deleting ||
    // Its own run is still on it, and a new one would drop that work.
    (yield* isCardRunInFlight(ctx, card)) ||
    (yield* pendingCardRuns(ctx, cardId)).length > 0
  ) {
    return "skipped";
  }
  const attempts = card.aiBackfillAttempts ?? 0;
  if (attempts >= MAX_AI_BACKFILL_ATTEMPTS) {
    yield* patchCard(ctx, cardId, {
      aiTags: [],
      processingStatus: {
        ...(card.processingStatus ?? {}),
        metadata: stageFailed(
          ctx.now,
          "ai_backfill_exhausted",
          card.processingStatus?.metadata
        ),
      },
      updatedAt: ctx.now,
    });
    return "exhausted";
  }
  yield* ctx.docs.patch(cards, cardId, { aiBackfillAttempts: attempts + 1 });
  return "claimed";
});

/** Queues an AI-only run for each card that is still waiting for AI. */
export const queueAiBackfill = Effect.fnUntraced(function* (ctx: WriteContext) {
  let queued = 0;
  let exhausted = 0;
  for (const cardId of yield* findCardsMissingAi(ctx)) {
    const claim = yield* claimAiBackfillCard(ctx, cardId);
    if (claim === "claimed") {
      yield* queueCardProcessing(ctx, cardId, {
        delayMs: queued * AI_BACKFILL_SPACING_MS,
        metadataOnly: true,
      });
      queued += 1;
    } else if (claim === "exhausted") {
      exhausted += 1;
      yield* Effect.logWarning(
        "[ai/backfill] Gave up after repeated failures",
        { cardId }
      );
    }
  }
  return { exhausted, queued };
});

export const runAiBackfill = Effect.fn("aiBackfill.run")(function* (
  bg: BackgroundContext
) {
  const { exhausted, queued } = yield* bg.writing(queueAiBackfill);
  if (queued > 0 || exhausted > 0) {
    yield* Effect.log("[aiBackfill] queued", { exhausted, queued });
  }
});
