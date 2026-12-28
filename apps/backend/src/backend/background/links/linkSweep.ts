import { pageArchiveSkipReason } from "@teak/shared/cards/pageArchive";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Effect, Random } from "effect";
import type { Doc } from "../../documents/model";
import { cards } from "../../vault/schema";
import { vaultRows } from "../../vault/vaultSql";
import type { WriteContext } from "../../writes/context";
import {
  isCardRunInFlight,
  pendingCardRuns,
  queueCardProcessing,
} from "../../writes/outbox";
import type { BackgroundContext } from "../context";
import { isCoreConfigured } from "../core";
import { askWorker, finishLinkCheck } from "./linkCheck";

// The background link check: four times a day each vault looks at a few of
// its saved links, the longest unchecked first, so a dead page is known
// before anyone opens it. Two dead answers at least a day apart mark the card
// gone (`goneAt`, `is:gone`); a live one takes the mark off, and queues a
// saved copy for a link that has none while its page can still be had.

type CardDoc = Doc<"cards">;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const LINK_SWEEP_BATCH = 10;
/** A copy fetches a whole page, so far fewer of those start in a round. */
export const LINK_SWEEP_COPIES = 2;
/** Copies start spread over the time to the next round. */
const COPY_SPREAD_MS = 5 * HOUR_MS;
export const LINK_SWEEP_EVERY_MS = 30 * DAY_MS;
/** A first dead answer is confirmed soon, but not the same day. */
export const LINK_SWEEP_CONFIRM_MS = DAY_MS;
/** Gone pages sometimes come back. */
export const LINK_SWEEP_GONE_MS = 7 * DAY_MS;
/** A sleeping link fetcher takes seconds to start, longer than one check. */
const FETCHER_START_MS = 10_000;

/** Teak's own trouble: it says nothing about the link. */
const FETCHER_DOWN = new Set([
  "fetcher_unavailable",
  "worker_declined",
  "worker_error",
]);

/** Another try at a copy would end the same way. */
const COPY_NEVER = new Set([
  "blocked_url",
  "not_html",
  "site_refused",
  "too_large",
]);

const dueLinks = (ctx: WriteContext) =>
  vaultRows<{ id: string; url: string }>(
    ctx.vault.sql<{ id: string; url: string }>`SELECT id, url FROM (
      SELECT cards.id AS id, cards.url AS url,
        cards.gone_at IS NULL AND link_checks.outcome = 'dead' AS confirming,
        max(coalesce(link_checks.swept_at, 0), coalesce(link_checks.checked_at, 0), cards.created_at)
          + CASE
              WHEN cards.gone_at IS NOT NULL THEN ${LINK_SWEEP_GONE_MS}
              WHEN link_checks.outcome = 'dead' THEN ${LINK_SWEEP_CONFIRM_MS}
              ELSE ${LINK_SWEEP_EVERY_MS}
            END AS due_at
      FROM cards LEFT JOIN link_checks ON link_checks.card_id = cards.id
      WHERE cards.type = 'link' AND cards.url IS NOT NULL AND cards.is_deleted IS NOT 1
    ) WHERE due_at <= ${ctx.now}
    ORDER BY coalesce(confirming, 0) DESC, due_at, id LIMIT ${LINK_SWEEP_BATCH}`
  );

const queueMissingCopy = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  delayMs: number
): Effect.fn.Return<boolean> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.pageArchive || pageArchiveSkipReason(card) !== null) {
    return false;
  }
  const stage = card.processingStatus?.archive;
  if (
    stage?.status === "in_progress" ||
    (stage?.status === "failed" && COPY_NEVER.has(stage.error ?? "")) ||
    (yield* isCardRunInFlight(ctx, card)) ||
    (yield* pendingCardRuns(ctx, cardId)).length > 0
  ) {
    return false;
  }
  yield* queueCardProcessing(ctx, cardId, { archiveOnly: true, delayMs });
  return true;
});

export const sweepSavedLinks = Effect.fn("sweeps.savedLinks")(function* (
  bg: BackgroundContext,
  fetcherStartMs = FETCHER_START_MS
) {
  const report = { alive: 0, copies: 0, dead: 0, unsure: 0 };
  if (!isCoreConfigured(bg.env)) {
    return report;
  }
  const due = yield* bg.writing((ctx) =>
    ctx.account.deleting ? Effect.succeed([]) : dueLinks(ctx)
  );
  let fetcherAwake = false;
  for (const { id: cardId, url: stored } of due) {
    const url = sanitizeExternalUrl(stored);
    let answer = url
      ? yield* askWorker(bg.env, url)
      : { outcome: "unsure" as const, reason: "blocked" };
    if (
      url &&
      !fetcherAwake &&
      (answer.reason === "timeout" || FETCHER_DOWN.has(answer.reason))
    ) {
      yield* Effect.sleep(fetcherStartMs);
      answer = yield* askWorker(bg.env, url);
    }
    if (FETCHER_DOWN.has(answer.reason)) {
      yield* Effect.logWarning("[sweep] link checks stopped early", {
        reason: answer.reason,
      });
      break;
    }
    fetcherAwake = true;
    const { httpStatus, outcome, reason } = answer;
    const delayMs = yield* Random.nextIntBetween(0, COPY_SPREAD_MS);
    const wantsCopy = outcome === "alive" && report.copies < LINK_SWEEP_COPIES;
    const copied = yield* bg.writing(
      Effect.fnUntraced(function* (ctx) {
        yield* finishLinkCheck(
          ctx,
          {
            cardId,
            outcome,
            reason,
            swept: true,
            url: url ?? stored,
            ...(httpStatus === undefined ? {} : { httpStatus }),
          },
          ctx.now
        );
        return wantsCopy && (yield* queueMissingCopy(ctx, cardId, delayMs));
      })
    );
    report[outcome] += 1;
    report.copies += Number(copied);
  }
  if (due.length > 0) {
    yield* Effect.log("[sweep] saved links checked", report);
  }
  return report;
});
