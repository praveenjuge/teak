import type { Doc } from "@teak/convex/_generated/dataModel";
import { sanitizeExternalUrl } from "@teak/convex/shared/utils/safeUrl";
import { urlHostForDisplay } from "@teak/convex/shared/utils/urlHost";
import type {
  FilesLinkCheckOutcome,
  FilesLinkCheckResult,
} from "@teak/files-protocol";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { tryResolveObjectUrl } from "../../reads/cards/fileUrls";
import type { ReadEnv } from "../../reads/context";
import { cards, linkChecks } from "../../vault/schema";
import {
  type AccountContext,
  type AccountWrites,
  accountWrite,
  requireOwner,
} from "../../writes/account/context";
import type { WriteContext } from "../../writes/context";
import { spendLimit } from "../../writes/rateLimits";
import { VaultDocs } from "../../writes/store";
import { callCoreOp, isCoreConfigured } from "../core";

// The dead-link fallback (`card/linkCheck.ts`). Opening a link card that has
// an archived copy asks `checkCardLinkForOpen` whether the original page is
// still there: a fresh answer is reused, else one check claims the card,
// asks the Core Worker (`check-link`) and records what it found. An answer
// Teak isn't sure of always opens the original. Each step that reads or
// writes the vault is its own transaction, as each is its own Convex query
// or mutation.

type CardDoc = Doc<"cards">;
type LinkCheckDoc = Doc<"linkChecks">;

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export const LINK_CHECK_ALIVE_TTL_MS = 24 * HOUR;
export const LINK_CHECK_DEAD_TTL_MS = 6 * HOUR;
export const LINK_CHECK_CLAIM_MS = 5000;
export const LINK_CHECK_WAIT_MS = 4000;
const LINK_CHECK_POLL_INTERVAL_MS = 250;
/** The Worker answers within 3.5 s; this covers the request around it. */
export const LINK_CHECK_WORKER_TIMEOUT_MS = 4000;
export const LINK_CHECK_ALIVE_REWRITE_MS = HOUR;

type StoredOutcome = "alive" | "dead";

/** What the open told analytics (`dead_link_checked`). */
type OpenOutcome = "alive" | "dead" | "unsure" | "cached_alive" | "cached_dead";

/** `linkOpenTargetValidator`. */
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

/** How a check waits and tells the time; tests pass their own. */
export interface LinkCheckDeps {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const defaultDeps: LinkCheckDeps = {
  now: Date.now,
  sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

const isFresh = (row: LinkCheckDoc | null, now: number) => {
  if (!(row?.outcome && row.checkedAt !== undefined)) {
    return false;
  }
  const ttl =
    row.outcome === "alive" ? LINK_CHECK_ALIVE_TTL_MS : LINK_CHECK_DEAD_TTL_MS;
  return now - row.checkedAt < ttl;
};

/** The card's check row (`by_cardId`, `.unique()`). */
const readRow = (
  docs: Pick<VaultDocs, "decode" | "select">,
  cardId: string
): LinkCheckDoc | null => {
  const rows = docs.decode<LinkCheckDoc>(
    linkChecks,
    docs
      .select(linkChecks)
      .where(eq(linkChecks.cardId, cardId))
      .limit(2)
      .values()
  );
  if (rows.length > 1) {
    throw new Error("unique() query returned more than one result");
  }
  return rows[0] ?? null;
};

const storedOutcome = (row: LinkCheckDoc): CachedAnswer => ({
  outcome: row.outcome as StoredOutcome,
  ...(row.reason === undefined ? {} : { reason: row.reason }),
});

/** `readLinkCheckState`: what opening the card needs to know. */
export const readLinkCheckState = (
  docs: VaultDocs,
  { cardId, userId }: { cardId: string; userId: string },
  now: number
): CheckState => {
  const card = docs.get<CardDoc>(cards, cardId);
  const url = sanitizeExternalUrl(card?.url);
  if (
    !(card && url) ||
    card.userId !== userId ||
    card.isDeleted ||
    card.type !== "link"
  ) {
    return { kind: "unavailable" };
  }
  if (!card.pageArchive) {
    return { kind: "original", url };
  }
  const row = readRow(docs, card._id);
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
    cached: row?.outcome && isFresh(row, now) ? storedOutcome(row) : null,
    url,
  };
};

/** `claimLinkCheck`: the right to check the card now, or why not. */
export const claimLinkCheck = (
  ctx: WriteContext,
  { cardId, userId }: { cardId: string; userId: string }
): Claim => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card || card.userId !== userId || card.isDeleted) {
    return { kind: "unavailable" };
  }
  const row = readRow(ctx.docs, cardId);
  if (row?.outcome && isFresh(row, ctx.now)) {
    return { kind: "cached", ...storedOutcome(row) };
  }
  if (row?.checkingUntil !== undefined && row.checkingUntil > ctx.now) {
    return { kind: "busy" };
  }
  if (!spendLimit(ctx, "linkChecks", { key: userId }).ok) {
    return { kind: "rate_limited" };
  }
  const checkingUntil = ctx.now + LINK_CHECK_CLAIM_MS;
  if (row) {
    ctx.docs.patch(linkChecks, row._id, { checkingUntil });
  } else {
    ctx.docs.insert(linkChecks, { cardId, checkingUntil, userId });
  }
  return { kind: "claimed" };
};

/**
 * `finishLinkCheck`: records what the check found, at `now`. An unsure
 * answer only releases the claim; a link edited or deleted meanwhile
 * keeps no row for the old link.
 */
export const finishLinkCheck = (
  ctx: WriteContext,
  {
    cardId,
    httpStatus,
    outcome,
    reason,
    url,
    userId,
  }: {
    cardId: string;
    httpStatus?: number;
    outcome: FilesLinkCheckOutcome;
    reason?: string;
    url: string;
    userId: string;
  },
  now: number
): null => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  const row = readRow(ctx.docs, cardId);
  if (!card || card.userId !== userId) {
    if (row) {
      ctx.docs.delete(linkChecks, row._id);
    }
    return null;
  }
  if (sanitizeExternalUrl(card.url) !== url) {
    return null;
  }
  if (outcome === "unsure") {
    if (row?.outcome) {
      ctx.docs.patch(linkChecks, row._id, { checkingUntil: undefined });
    } else if (row) {
      ctx.docs.delete(linkChecks, row._id);
    }
    return null;
  }
  if (
    row &&
    outcome === "alive" &&
    row.outcome === "alive" &&
    row.httpStatus === httpStatus &&
    row.checkedAt !== undefined &&
    now - row.checkedAt < LINK_CHECK_ALIVE_REWRITE_MS
  ) {
    if (row.checkingUntil !== undefined) {
      ctx.docs.patch(linkChecks, row._id, { checkingUntil: undefined });
    }
    return null;
  }
  const fields = {
    checkedAt: now,
    checkingUntil: undefined,
    httpStatus,
    outcome,
    reason,
  };
  if (row) {
    ctx.docs.patch(linkChecks, row._id, fields);
  } else {
    ctx.docs.insert(linkChecks, { cardId, userId, ...fields });
  }
  return null;
};

/** `readLinkCheck`: the row a waiting open polls. */
const readLinkCheck = (docs: VaultDocs, cardId: string, now: number) => {
  const row = readRow(docs, cardId);
  return row
    ? {
        checkingUntil: row.checkingUntil,
        fresh: isFresh(row, now),
        outcome: row.outcome as StoredOutcome | undefined,
        reason: row.reason,
      }
    : null;
};

/** `waitForCheckInFlight`: another open's answer, if it lands in time. */
const waitForCheckInFlight = async (
  docs: VaultDocs,
  cardId: string,
  deps: LinkCheckDeps
): Promise<CachedAnswer | null> => {
  const deadline = deps.now() + LINK_CHECK_WAIT_MS;
  while (deps.now() < deadline) {
    await deps.sleep(LINK_CHECK_POLL_INTERVAL_MS);
    const row = readLinkCheck(docs, cardId, deps.now());
    if (row?.outcome && row.fresh) {
      return {
        outcome: row.outcome,
        ...(row.reason === undefined ? {} : { reason: row.reason }),
      };
    }
    if (row?.checkingUntil === undefined || row.checkingUntil <= deps.now()) {
      return null;
    }
  }
  return null;
};

const OUTCOMES = new Set<FilesLinkCheckOutcome>(["alive", "dead", "unsure"]);

type CheckAnswer = Omit<FilesLinkCheckResult, "reason"> & { reason: string };

/** `askWorker`: the Core Worker's look at the page; never throws. */
const askWorker = async (env: ReadEnv, url: string): Promise<CheckAnswer> => {
  try {
    const answer = await callCoreOp(env, {
      op: "check-link",
      params: { url },
      timeoutMs: LINK_CHECK_WORKER_TIMEOUT_MS,
    });
    if (answer.kind === "ok" && OUTCOMES.has(answer.data.outcome)) {
      return answer.data;
    }
    return { outcome: "unsure", reason: "worker_declined" };
  } catch {
    // Unreachable, slow, or a Worker deployed before `check-link`.
    return { outcome: "unsure", reason: "worker_error" };
  }
};

/** `getR2Url` for the archived copy, or nothing when it can't be signed. */
const signedArchiveUrl = (env: ReadEnv, key: string) =>
  tryResolveObjectUrl(env, key)
    .then((url) => url ?? undefined)
    .catch(() => undefined);

/** `checkCardLinkFor`: where opening the card should go. */
export const checkCardLinkFor = async (
  ctx: AccountContext,
  userId: string,
  cardId: string,
  deps: LinkCheckDeps = defaultDeps
): Promise<LinkOpenTarget> => {
  const docs = new VaultDocs(ctx.read.vault);
  const state = readLinkCheckState(docs, { cardId, userId }, deps.now());
  if (state.kind === "unavailable") {
    return { target: "unavailable" };
  }
  if (state.kind === "original") {
    return { target: "original", url: state.url };
  }
  const { archive, url } = state;
  const original = (outcome: OpenOutcome, reason?: string): LinkOpenTarget => ({
    target: "original",
    url,
    outcome,
    ...(reason ? { reason } : {}),
  });
  const archived = async (
    outcome: OpenOutcome,
    reason?: string
  ): Promise<LinkOpenTarget> => {
    const archiveUrl = await signedArchiveUrl(ctx.env, archive.storageKey);
    return {
      target: "archive",
      url,
      ...(archiveUrl ? { archiveUrl } : {}),
      capturedAt: archive.capturedAt,
      kind: archive.kind,
      ...(archive.sourceHost ? { sourceHost: archive.sourceHost } : {}),
      outcome,
      ...(reason ? { reason } : {}),
    };
  };
  const cached = (answer: CachedAnswer) =>
    answer.outcome === "dead"
      ? archived("cached_dead", answer.reason)
      : Promise.resolve(original("cached_alive", answer.reason));

  if (state.cached) {
    return await cached(state.cached);
  }
  if (!isCoreConfigured(ctx.env)) {
    return original("unsure", "unconfigured");
  }
  const claim = await ctx.vault((write) =>
    claimLinkCheck(write, { cardId: state.cardId, userId })
  );
  switch (claim.kind) {
    case "unavailable":
      return { target: "unavailable" };
    case "cached":
      return await cached(claim);
    case "rate_limited":
      return original("unsure", "rate_limited");
    case "busy": {
      const answer = await waitForCheckInFlight(docs, state.cardId, deps);
      return answer ? await cached(answer) : original("unsure", "in_flight");
    }
    default:
      break;
  }
  let result: CheckAnswer = { outcome: "unsure", reason: "aborted" };
  try {
    result = await askWorker(ctx.env, url);
  } finally {
    const finishedAt = deps.now();
    await ctx.vault((write) =>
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
        finishedAt
      )
    );
  }
  return result.outcome === "dead"
    ? await archived("dead", result.reason)
    : original(result.outcome, result.reason);
};

/** The app API's link check, with the clock and wait it runs on. */
export const linkCheckWrites = (
  deps: LinkCheckDeps = defaultDeps
): AccountWrites => ({
  "card/linkCheck:checkCardLinkForOpen": accountWrite(
    z.strictObject({ cardId: z.string() }),
    async (ctx, { cardId }) => {
      const { teakUserId } = requireOwner(ctx);
      return await checkCardLinkFor(ctx, teakUserId, cardId, deps);
    }
  ),
});

export const LINK_CHECK_WRITES: AccountWrites = linkCheckWrites();
