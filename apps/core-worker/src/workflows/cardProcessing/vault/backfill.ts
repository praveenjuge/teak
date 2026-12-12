import type { Doc } from "@teak/api/appApi/model";
import { stageFailed } from "@teak/shared/processingStatus";
import { Effect } from "effect";
import { runRejectingAsThrown } from "../../../backend/background/causeMessage";
import type { BackgroundContext } from "../../../backend/background/context";
import { patchCard } from "../../../backend/cards/cardWrites";
import { cardNeedsAiMetadata } from "../../../backend/cards/derived";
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
import { type ClusterEnv, startAiBackfill } from "../../../cluster";

// The AI backfill (`ai/backfill.ts`, `ai/queries.ts`): cards whose AI output
// never came are claimed a batch at a time, each attempt counted, and handed
// to a durable AI backfill run (src/cluster/aiBackfill.ts), which runs
// their AI steps against the vault.
// A card that failed every attempt in a day gives up with no tags.

type CardDoc = Doc<"cards">;

const AI_BACKFILL_INTERVAL_HOURS = 6;
const AI_BACKFILL_RETRY_WINDOW_HOURS = 24;
const MAX_AI_BACKFILL_ATTEMPTS =
  AI_BACKFILL_RETRY_WINDOW_HOURS / AI_BACKFILL_INTERVAL_HOURS;
const AI_BACKFILL_BATCH_SIZE = 50;
const AI_BACKFILL_GRACE_MS = 5 * 60 * 1000;
const AI_BACKFILL_SCAN_LIMIT = 5 * AI_BACKFILL_BATCH_SIZE;

/**
 * `findCardsMissingAiCandidates`: cards still waiting for AI output five
 * minutes after they were saved, half of each pass from the oldest and half
 * from the newest, outside Trash.
 */
const findCardsMissingAi = (ctx: WriteContext): string[] => {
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
      const ids = vaultQuery<{ id: string }>(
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
};

type AiBackfillClaim =
  | { outcome: "claimed"; attempt: number; rev: number }
  | { outcome: "exhausted" | "skipped" };

/** `claimAiBackfillCard`: counts one more attempt, or gives up. */
const claimAiBackfillCard = (
  ctx: WriteContext,
  cardId: string
): AiBackfillClaim => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (
    !card ||
    card.isDeleted === true ||
    !cardNeedsAiMetadata(card) ||
    ctx.account.deleting
  ) {
    return { outcome: "skipped" };
  }
  const attempts = card.aiBackfillAttempts ?? 0;
  if (attempts >= MAX_AI_BACKFILL_ATTEMPTS) {
    patchCard(ctx, cardId, {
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
    return { outcome: "exhausted" };
  }
  ctx.docs.patch(cards, cardId, { aiBackfillAttempts: attempts + 1 });
  return {
    outcome: "claimed",
    attempt: attempts + 1,
    rev: card.processingRev ?? 0,
  };
};

export interface AiBackfillCards {
  /** `attempt` counts the card's claims, so each claim is its own run. */
  cards: { attempt: number; cardId: string; rev: number }[];
  exhausted: number;
}

/** `claimAiBackfillCards`. */
export const claimAiBackfillCards = (ctx: WriteContext): AiBackfillCards => {
  const claimed: AiBackfillCards["cards"] = [];
  let exhausted = 0;
  for (const cardId of findCardsMissingAi(ctx)) {
    const claim = claimAiBackfillCard(ctx, cardId);
    if (claim.outcome === "claimed") {
      claimed.push({ attempt: claim.attempt, cardId, rev: claim.rev });
    } else if (claim.outcome === "exhausted") {
      exhausted += 1;
      console.warn("[ai/backfill] Gave up after repeated failures", {
        cardId,
      });
    }
  }
  return { cards: claimed, exhausted };
};

/** `releaseAiBackfillCards`: hands back attempts a failed hand-off took. */
export const releaseAiBackfillCards = (
  ctx: WriteContext,
  cardIds: readonly string[]
): null => {
  for (const cardId of cardIds) {
    const attempts =
      ctx.docs.get<CardDoc>(cards, cardId)?.aiBackfillAttempts ?? 0;
    if (attempts > 0 && !ctx.account.deleting) {
      ctx.docs.patch(cards, cardId, { aiBackfillAttempts: attempts - 1 });
    }
  }
  return null;
};

/** Hands claimed cards to the AI backfill runs (`startAiBackfill`). */
export type AiBackfillHandOff = (
  env: BackgroundContext["env"],
  vault: string,
  cards: AiBackfillCards["cards"]
) => Promise<void>;

const startRuns: AiBackfillHandOff = (env, vault, claimed) =>
  startAiBackfill(env as unknown as ClusterEnv, vault, claimed);

/**
 * The vault's AI backfill pass (`enqueueAiBackfill`): claims a batch and
 * starts an `AiBackfill` run for each (src/cluster/aiBackfill.ts),
 * releasing the claims when that fails. Answers how many cards it handed off.
 */
export const runAiBackfill = (
  bg: BackgroundContext,
  handOff: AiBackfillHandOff = startRuns
): Promise<number> =>
  runRejectingAsThrown(
    Effect.gen(function* () {
      const { cards: claimed, exhausted } =
        yield* bg.writing(claimAiBackfillCards);
      if (exhausted > 0) {
        console.warn("[aiBackfill] gave up on cards after repeated failures", {
          exhausted,
        });
      }
      if (claimed.length === 0) {
        return 0;
      }
      yield* Effect.tryPromise(() =>
        handOff(bg.env, bg.teakUserId, claimed)
      ).pipe(
        Effect.onError(() =>
          bg
            .writing((ctx) =>
              releaseAiBackfillCards(
                ctx,
                claimed.map(({ cardId }) => cardId)
              )
            )
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logError(
                  "[aiBackfill] could not release claimed cards",
                  cause
                )
              )
            )
        ),
        Effect.mapError((error) => error.cause)
      );
      return claimed.length;
    })
  );
