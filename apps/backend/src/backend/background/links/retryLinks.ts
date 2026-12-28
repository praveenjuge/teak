import { Effect } from "effect";
import { patchCard } from "../../cards/cardWrites";
import type { Doc } from "../../documents/model";
import { cards } from "../../vault/schema";
import type { WriteContext } from "../../writes/context";
import {
  isCardRunInFlight,
  pendingCardRuns,
  queueCardProcessing,
} from "../../writes/outbox";

// A card run tries a link's page for about three minutes. When the link
// fetcher, the network or the site is down for longer, the card is left with
// no title, picture or tags. Four times a day this gives such new links
// another run, each wait about twice the last, until RETRY_FOR_MS.

type CardDoc = Doc<"cards">;

const RETRY_FOR_MS = 3 * 24 * 60 * 60 * 1000;
const RETRY_BATCH = 20;
const SCAN_LIMIT = 200;
/** Runs start this far apart, so an outage's links don't all come at once. */
const RETRY_SPACING_MS = 5000;

/** Failures that say nothing lasting about the page. */
const PASSING_FAILURES = new Set([
  "error",
  "fetching_paused",
  "network_error",
  "rate_limit",
  "scrape_error",
  "timeout",
]);

const isDue = (card: CardDoc, now: number): boolean => {
  const preview = card.metadata?.linkPreview;
  if (!preview) {
    // Its run was lost before it could say anything.
    return true;
  }
  const lastTry = preview.fetchedAt ?? card.creationTime;
  return (
    preview.status === "error" &&
    PASSING_FAILURES.has(preview.error?.type ?? "") &&
    now - lastTry >= lastTry - card.creationTime
  );
};

/** Queues another run for new links whose page couldn't be reached. */
export const retryFailedLinks = Effect.fn("links.retryFailed")(function* (
  ctx: WriteContext
) {
  if (ctx.account.deleting) {
    return 0;
  }
  const failed = yield* ctx.docs.all<CardDoc>(
    cards,
    ctx.docs
      .sql`WHERE type = ${"link"} AND url IS NOT NULL AND is_deleted IS NOT 1
        AND metadata_status IN ('failed', 'pending')
        AND creation_time > ${ctx.now - RETRY_FOR_MS}
        ORDER BY creation_time LIMIT ${SCAN_LIMIT}`
  );
  let queued = 0;
  for (const card of failed) {
    if (queued >= RETRY_BATCH) {
      break;
    }
    if (
      !isDue(card, ctx.now) ||
      (yield* isCardRunInFlight(ctx, card)) ||
      (yield* pendingCardRuns(ctx, card.id)).length > 0
    ) {
      continue;
    }
    // A run fetches the page only for a link that is waiting for it.
    yield* patchCard(ctx, card.id, { metadataStatus: "pending" });
    yield* queueCardProcessing(ctx, card.id, {
      delayMs: queued * RETRY_SPACING_MS,
    });
    queued += 1;
  }
  if (queued > 0) {
    yield* Effect.log("[sweep] links queued for another try", { queued });
  }
  return queued;
});
