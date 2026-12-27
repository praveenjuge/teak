import type { Doc } from "@teak/api/appApi/model";
import { sanitizeExternalUrl } from "@teak/shared/utils/safeUrl";
import { urlHostForDisplay } from "@teak/shared/utils/urlHost";
import { Effect, Schema } from "effect";
import type {
  FilesLinkCheckOutcome,
  FilesLinkCheckResult,
} from "../../../protocol";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
  owner,
} from "../../account/context";
import { patchCard } from "../../cards/cardWrites";
import { objectUrl } from "../../cards/fileUrls";
import type { ReadEnv } from "../../reads/context";
import { cards, linkChecks } from "../../vault/schema";
import type { WriteContext } from "../../writes/context";
import { spendLimit } from "../../writes/rateLimits";
import { VaultDocs } from "../../writes/store";
import { coreOp, isCoreConfigured } from "../core";

// The dead-link fallback (`card/linkCheck.ts`). Opening a link card that has
// an archived copy asks `checkCardLinkForOpen` whether the original page is
// still there: a fresh answer is reused, else one check claims the card,
// asks the Core Worker (`check-link`) and records what it found. An answer
// Teak isn't sure of always opens the original. Each step that reads or
// writes the vault is its own transaction.

type CardDoc = Doc<"cards">;
type LinkCheckDoc = Doc<"linkChecks">;

// A background sweep (linkSweep.ts) looks at every saved link over time and
// records what it finds here too. Only it marks a card gone.

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export const LINK_CHECK_ALIVE_TTL_MS = 24 * HOUR;
export const LINK_CHECK_DEAD_TTL_MS = 6 * HOUR;
/** A card marked gone opens its copy at once; the sweep looks again weekly. */
export const LINK_CHECK_GONE_TTL_MS = 8 * 24 * HOUR;
export const LINK_CHECK_CLAIM_MS = 5000;
export const LINK_CHECK_WAIT_MS = 4000;
const LINK_CHECK_POLL_INTERVAL_MS = 250;
export const LINK_CHECK_WORKER_TIMEOUT_MS = 4000;
export const LINK_CHECK_ALIVE_REWRITE_MS = HOUR;

type StoredOutcome = "alive" | "dead";

type OpenOutcome = "alive" | "dead" | "unsure" | "cached_alive" | "cached_dead";

export type LinkOpenTarget =
  | { target: "unavailable" }
  | {
      target: "original";
      url: string;
      outcome?: OpenOutcome;
      reason?: string;
    }
  | {
      target: "archive";
      url: string;
      archiveUrl?: string;
      capturedAt: number;
      kind: "full" | "text_only";
      sourceHost?: string;
      outcome: OpenOutcome;
      reason?: string;
    };

interface CachedAnswer {
  outcome: StoredOutcome;
  reason?: string;
}

type CheckState =
  | { kind: "unavailable" }
  | { kind: "original"; url: string }
  | {
      archive: {
        capturedAt: number;
        kind: "full" | "text_only";
        sourceHost?: string;
        storageKey: string;
      };
      cached: CachedAnswer | null;
      cardId: string;
      kind: "archive";
      url: string;
    };

type Claim =
  | { kind: "claimed" | "busy" | "rate_limited" | "unavailable" }
  | ({ kind: "cached" } & CachedAnswer);

export interface LinkCheckDeps {
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultDeps: LinkCheckDeps = {
  now: Date.now,
};

const isFresh = (row: LinkCheckDoc | null, now: number, gone = false) => {
  if (!(row?.outcome && row.checkedAt !== undefined)) {
    return false;
  }
  const deadTtl = gone ? LINK_CHECK_GONE_TTL_MS : LINK_CHECK_DEAD_TTL_MS;
  const ttl = row.outcome === "alive" ? LINK_CHECK_ALIVE_TTL_MS : deadTtl;
  return now - row.checkedAt < ttl;
};

const readRow = Effect.fnUntraced(function* (
  docs: Pick<VaultDocs, "all" | "sql">,
  cardId: string
): Effect.fn.Return<LinkCheckDoc | null> {
  const rows = yield* docs.all<LinkCheckDoc>(
    linkChecks,
    docs.sql`WHERE card_id = ${cardId} LIMIT 2`
  );
  if (rows.length > 1) {
    return yield* Effect.die(
      new Error("unique() query returned more than one result")
    );
  }
  return rows[0] ?? null;
});

const storedOutcome = (row: LinkCheckDoc): CachedAnswer => ({
  outcome: row.outcome as StoredOutcome,
  ...(row.reason === undefined ? {} : { reason: row.reason }),
});

export const readLinkCheckState = Effect.fnUntraced(function* (
  docs: VaultDocs,
  { cardId }: { cardId: string },
  now: number
): Effect.fn.Return<CheckState> {
  const card = yield* docs.get<CardDoc>(cards, cardId);
  const url = sanitizeExternalUrl(card?.url);
  if (!(card && url) || card.isDeleted || card.type !== "link") {
    return { kind: "unavailable" };
  }
  if (!card.pageArchive) {
    return { kind: "original", url };
  }
  const row = yield* readRow(docs, card._id);
  const sourceHost =
    urlHostForDisplay(card.pageArchive.sourceUrl) ?? urlHostForDisplay(url);
  return {
    kind: "archive",
    archive: {
      capturedAt: card.pageArchive.capturedAt,
      kind: card.pageArchive.kind,
      ...(sourceHost === undefined ? {} : { sourceHost }),
      storageKey: card.pageArchive.storageKey,
    },
    cardId: card._id,
    cached:
      row?.outcome && isFresh(row, now, card.goneAt !== undefined)
        ? storedOutcome(row)
        : null,
    url,
  };
});

export const claimLinkCheck = Effect.fnUntraced(function* (
  ctx: WriteContext,
  { cardId, userId }: { cardId: string; userId: string }
): Effect.fn.Return<Claim> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.isDeleted) {
    return { kind: "unavailable" };
  }
  const row = yield* readRow(ctx.docs, cardId);
  if (row?.outcome && isFresh(row, ctx.now, card.goneAt !== undefined)) {
    return { kind: "cached", ...storedOutcome(row) };
  }
  if (row?.checkingUntil !== undefined && row.checkingUntil > ctx.now) {
    return { kind: "busy" };
  }
  if (!(yield* spendLimit(ctx, "linkChecks", { key: userId })).ok) {
    return { kind: "rate_limited" };
  }
  const checkingUntil = ctx.now + LINK_CHECK_CLAIM_MS;
  if (row) {
    yield* ctx.docs.patch(linkChecks, row._id, { checkingUntil });
  } else {
    yield* ctx.docs.insert(linkChecks, { cardId, checkingUntil });
  }
  return { kind: "claimed" };
});

/**
 * Records an answer. `swept` is the background sweep's: it notes when it
 * looked, and a second dead answer in a row, at least a day after the first
 * (linkSweep.ts), marks the card gone. Any live answer takes the mark off.
 */
export const finishLinkCheck = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    cardId,
    httpStatus,
    outcome,
    reason,
    swept = false,
    url,
  }: {
    cardId: string;
    httpStatus?: number;
    outcome: FilesLinkCheckOutcome;
    reason?: string;
    swept?: boolean;
    url: string;
    userId?: string;
  },
  now: number
): Effect.fn.Return<null> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  const row = yield* readRow(ctx.docs, cardId);
  if (!card) {
    if (row) {
      yield* ctx.docs.delete(linkChecks, row._id);
    }
    return null;
  }
  if ((sanitizeExternalUrl(card.url) ?? card.url) !== url) {
    return null;
  }
  const sweptAt = swept ? { sweptAt: now } : {};
  if (outcome === "unsure") {
    if (row && (swept || row.outcome || row.sweptAt !== undefined)) {
      yield* ctx.docs.patch(linkChecks, row._id, {
        checkingUntil: undefined,
        ...sweptAt,
      });
    } else if (row) {
      yield* ctx.docs.delete(linkChecks, row._id);
    } else if (swept) {
      yield* ctx.docs.insert(linkChecks, { cardId, ...sweptAt });
    }
    return null;
  }
  const cameBack = outcome === "alive" && card.goneAt !== undefined;
  const confirmedGone =
    outcome === "dead" &&
    swept &&
    row?.outcome === "dead" &&
    card.goneAt === undefined;
  if (cameBack || confirmedGone) {
    yield* patchCard(ctx, cardId, {
      goneAt: confirmedGone ? now : undefined,
      updatedAt: now,
    });
  }
  if (
    row &&
    outcome === "alive" &&
    row.outcome === "alive" &&
    row.httpStatus === httpStatus &&
    row.checkedAt !== undefined &&
    now - row.checkedAt < LINK_CHECK_ALIVE_REWRITE_MS
  ) {
    if (swept || row.checkingUntil !== undefined) {
      yield* ctx.docs.patch(linkChecks, row._id, {
        checkingUntil: undefined,
        ...sweptAt,
      });
    }
    return null;
  }
  const fields = {
    checkedAt: now,
    checkingUntil: undefined,
    httpStatus,
    outcome,
    reason,
    ...sweptAt,
  };
  if (row) {
    yield* ctx.docs.patch(linkChecks, row._id, fields);
  } else {
    yield* ctx.docs.insert(linkChecks, { cardId, ...fields });
  }
  return null;
});

const readLinkCheck = Effect.fnUntraced(function* (
  docs: VaultDocs,
  cardId: string,
  now: number
) {
  const row = yield* readRow(docs, cardId);
  return row
    ? {
        checkingUntil: row.checkingUntil,
        fresh: isFresh(row, now),
        outcome: row.outcome as StoredOutcome | undefined,
        reason: row.reason,
      }
    : null;
});

const waitForCheckInFlight = Effect.fnUntraced(function* (
  docs: VaultDocs,
  cardId: string,
  deps: LinkCheckDeps
) {
  const deadline = deps.now() + LINK_CHECK_WAIT_MS;
  while (deps.now() < deadline) {
    const { sleep } = deps;
    yield* sleep
      ? Effect.promise(() => sleep(LINK_CHECK_POLL_INTERVAL_MS))
      : Effect.sleep(LINK_CHECK_POLL_INTERVAL_MS);
    const row = yield* readLinkCheck(docs, cardId, deps.now());
    if (row?.outcome && row.fresh) {
      const answer: CachedAnswer = {
        outcome: row.outcome,
        ...(row.reason === undefined ? {} : { reason: row.reason }),
      };
      return answer;
    }
    if (row?.checkingUntil === undefined || row.checkingUntil <= deps.now()) {
      return null;
    }
  }
  return null;
});

const OUTCOMES = new Set<FilesLinkCheckOutcome>(["alive", "dead", "unsure"]);

type CheckAnswer = Omit<FilesLinkCheckResult, "reason"> & { reason: string };

/** `askWorker`: the Core Worker's look at the page; never fails. */
export const askWorker = (
  env: ReadEnv,
  url: string
): Effect.Effect<CheckAnswer> =>
  coreOp(env, (core) => core.checkLink({ url }), {
    timeoutMs: LINK_CHECK_WORKER_TIMEOUT_MS,
  }).pipe(
    Effect.map(
      (answer): CheckAnswer =>
        answer.kind === "ok" && OUTCOMES.has(answer.data.outcome)
          ? answer.data
          : { outcome: "unsure", reason: "worker_declined" }
    ),
    Effect.catchCause(() =>
      Effect.succeed<CheckAnswer>({ outcome: "unsure", reason: "worker_error" })
    )
  );

/** `getR2Url` for the archived copy, or nothing when it can't be signed. */
const signedArchiveUrl = (env: ReadEnv, key: string) =>
  objectUrl(env, key).pipe(
    Effect.map((url) => url ?? undefined),
    Effect.orElseSucceed(() => undefined)
  );

export const checkCardLinkFor = Effect.fn("links.checkCardLink")(function* (
  ctx: AccountContext,
  userId: string,
  cardId: string,
  deps: LinkCheckDeps = defaultDeps
) {
  const docs = new VaultDocs(ctx.read.vault);
  const state = yield* readLinkCheckState(docs, { cardId }, deps.now());
  if (state.kind === "unavailable") {
    return { target: "unavailable" } as LinkOpenTarget;
  }
  if (state.kind === "original") {
    return { target: "original", url: state.url } as LinkOpenTarget;
  }
  const { archive, url } = state;
  const original = (outcome: OpenOutcome, reason?: string): LinkOpenTarget => ({
    target: "original",
    url,
    outcome,
    ...(reason ? { reason } : {}),
  });
  const archived = (outcome: OpenOutcome, reason?: string) =>
    signedArchiveUrl(ctx.env, archive.storageKey).pipe(
      Effect.map(
        (archiveUrl): LinkOpenTarget => ({
          target: "archive",
          url,
          ...(archiveUrl ? { archiveUrl } : {}),
          capturedAt: archive.capturedAt,
          kind: archive.kind,
          ...(archive.sourceHost ? { sourceHost: archive.sourceHost } : {}),
          outcome,
          ...(reason ? { reason } : {}),
        })
      )
    );
  const cached = (answer: CachedAnswer) =>
    answer.outcome === "dead"
      ? archived("cached_dead", answer.reason)
      : Effect.succeed(original("cached_alive", answer.reason));

  if (state.cached) {
    return yield* cached(state.cached);
  }
  if (!isCoreConfigured(ctx.env)) {
    return original("unsure", "unconfigured");
  }
  const claim = yield* ctx.writing((write) =>
    claimLinkCheck(write, { cardId: state.cardId, userId })
  );
  switch (claim.kind) {
    case "unavailable":
      return { target: "unavailable" } as LinkOpenTarget;
    case "cached":
      return yield* cached(claim);
    case "rate_limited":
      return original("unsure", "rate_limited");
    case "busy": {
      const answer = yield* waitForCheckInFlight(docs, state.cardId, deps);
      return answer ? yield* cached(answer) : original("unsure", "in_flight");
    }
    default:
      break;
  }
  const finish = (result: CheckAnswer) =>
    ctx.writing((write) =>
      finishLinkCheck(
        write,
        {
          cardId: state.cardId,
          outcome: result.outcome,
          url,
          userId,
          ...(result.httpStatus === undefined
            ? {}
            : { httpStatus: result.httpStatus }),
          reason: result.reason,
        },
        deps.now()
      )
    );
  const result = yield* askWorker(ctx.env, url).pipe(
    Effect.onInterrupt(() =>
      finish({ outcome: "unsure", reason: "aborted" }).pipe(Effect.ignoreCause)
    )
  );
  yield* finish(result);
  return result.outcome === "dead"
    ? yield* archived("dead", result.reason)
    : original(result.outcome, result.reason);
});

export const linkCheckWrites = (
  deps: LinkCheckDeps = defaultDeps
): AccountWrites => ({
  "card/linkCheck:checkCardLinkForOpen": accountWrite(
    Schema.Struct({ cardId: Schema.String }),
    (ctx, { cardId }) =>
      Effect.flatMap(owner(ctx), ({ teakUserId }) =>
        checkCardLinkFor(ctx, teakUserId, cardId, deps)
      )
  ),
});

export const LINK_CHECK_WRITES: AccountWrites = linkCheckWrites();
