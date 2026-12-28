import type { Doc } from "@teak/api/appApi/model";
import type {
  ServerEventCatalog,
  ServerEventName,
} from "@teak/shared/analytics";
import { Effect } from "effect";
import {
  cardProcessingInstanceId,
  MAX_DISPATCH_DELETE_KEYS,
} from "../../protocol";
import { uuidUnsafe } from "../../services/crypto";
import { checkKeyInNamespace } from "../background/core";
import { cards, workflowDispatches } from "../vault/schema";
import type { WriteContext } from "./context";

// The work a write starts outside the vault, recorded in the vault's outbox
// in the same transaction (`workflowDispatch/outbox.ts`,
// `card/processingRuns.ts`, `storage/objectDeletion.ts`,
// `telemetry/schedule.ts`): card-processing runs, stored objects to delete
// and backend analytics events. The vault's alarm hands due rows to the
// Core Worker (src/background/dispatch.ts).

type CardDoc = Doc<"cards">;
type DispatchDoc = Doc<"workflowDispatches">;

/**
 * Outside work a write records for later: a deleted account's vectors and
 * its PostHog person, and a new
 * account's onboarding cards, whose files the Core Worker stores, and the
 * file of a card made as it landed (`uploads/fileCards.ts`). The vault
 * does these itself when they come due (`call` kinds in
 * src/background/dispatch.ts).
 */
export type CallDispatchKind =
  | "purgeUserVectors"
  | "deleteAnalyticsPerson"
  | "addOnboardingCards"
  | "anchorPendingHighlights"
  | "cleanupImport"
  | "retryEmailAttachment"
  | "storeCardFile";

interface NewDispatch {
  cardId?: string;
  delayMs?: number;
  instanceId?: string;
  key: string;
  keys?: string[];
  kind: DispatchDoc["kind"] | CallDispatchKind;
  params?: unknown;
  reset?: true;
  rev?: number;
}

export const insertDispatch = (
  ctx: WriteContext,
  { delayMs = 0, ...fields }: NewDispatch
): Effect.Effect<string> =>
  ctx.docs.insert(workflowDispatches, {
    ...fields,
    createdAt: ctx.now,
    notBefore: ctx.now + delayMs,
    state: "pending",
  });

export interface VaultTaskParams {
  args: unknown;
  name: string;
}

export const queueVaultTask = Effect.fnUntraced(function* (
  ctx: WriteContext,
  delayMs: number,
  name: string,
  args: unknown
): Effect.fn.Return<void> {
  yield* insertDispatch(ctx, {
    delayMs,
    key: `task:${name}`,
    kind: "vaultTask",
    params: { args, name } satisfies VaultTaskParams,
  });
});

export const queueObjectDeletion = Effect.fnUntraced(function* (
  ctx: WriteContext,
  keys: string | undefined | readonly (string | undefined)[]
): Effect.fn.Return<number> {
  const listed = typeof keys === "object" ? keys : [keys];
  const usable = [
    ...new Set(listed.filter((key): key is string => Boolean(key))),
  ];
  for (const key of usable) {
    yield* Effect.orDie(Effect.fromResult(checkKeyInNamespace(ctx.env, key)));
  }
  for (let i = 0; i < usable.length; i += MAX_DISPATCH_DELETE_KEYS) {
    yield* insertDispatch(ctx, {
      key: "deleteObjects",
      keys: usable.slice(i, i + MAX_DISPATCH_DELETE_KEYS),
      kind: "deleteObjects",
    });
  }
  return usable.length;
});

/**
 * `queueBackendEvent`: one backend analytics event for the Core Worker to
 * send to PostHog. The dispatcher sends it only where capture is on
 * (`POSTHOG_PROJECT_TOKEN`).
 */
export const queueBackendEvent = Effect.fnUntraced(function* <
  Name extends ServerEventName,
>(
  ctx: WriteContext,
  event: Name,
  distinctId: string | undefined,
  properties: ServerEventCatalog[Name],
  set?: Record<string, unknown>
): Effect.fn.Return<void> {
  yield* insertDispatch(ctx, {
    key: "analytics",
    kind: "analyticsEvent",
    params: {
      ...(distinctId ? { distinctId } : {}),
      event,
      properties: { surface: "backend", ...properties },
      ...(set ? { set } : {}),
      timestamp: new Date(ctx.now).toISOString(),
      uuid: uuidUnsafe(),
    },
  });
});

export const queueCardOutcome = Effect.fnUntraced(function* (
  ctx: WriteContext,
  args: {
    cardId?: string;
    cardType?: string;
    errorClass?: string;
    outcome: "success" | "failure";
    source?: string;
    userId?: string;
  }
): Effect.fn.Return<void> {
  const properties = {
    card_type: args.cardType ?? "unknown",
    source: args.source ?? "unknown",
  };
  if (args.outcome === "success") {
    yield* queueBackendEvent(ctx, "card_created", args.userId, properties);
  } else {
    yield* queueBackendEvent(ctx, "card_create_failed", args.userId, {
      ...properties,
      error_class: args.errorClass,
    });
  }
});

const runOf = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc
): Effect.fn.Return<DispatchDoc | null> {
  const rev = card.processingRev;
  if (!rev) {
    return null;
  }
  const [row] = yield* ctx.docs.all<DispatchDoc>(
    workflowDispatches,
    ctx.docs
      .sql`WHERE instance_id = ${cardProcessingInstanceId(card._id, rev)} ORDER BY creation_time LIMIT 1`
  );
  return row ?? null;
});

/**
 * `isCardRunInFlight`: the card's current run was handed to the Worker and
 * hasn't finished, so a new run would drop its work.
 */
export const isCardRunInFlight = Effect.fnUntraced(function* (
  ctx: WriteContext,
  card: CardDoc
) {
  return (yield* runOf(ctx, card))?.state === "sent";
});

interface CardRunParams {
  archiveOnly?: true;
  articleOnly?: true;
  cardId: string;
  metadataOnly?: true;
  refresh?: true;
  rev: number;
}

export const queueCardProcessing = Effect.fnUntraced(function* (
  ctx: WriteContext,
  cardId: string,
  options: {
    archiveOnly?: boolean;
    articleOnly?: boolean;
    delayMs?: number;
    metadataOnly?: boolean;
    refresh?: boolean;
    reset?: boolean;
  } = {}
): Effect.fn.Return<{ instanceId: string; rev: number } | null> {
  const card = yield* ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return null;
  }
  const current = yield* runOf(ctx, card);
  const replacedRow = current?.state === "pending" ? current : null;
  const replaced =
    replacedRow?.kind === "cardProcessing"
      ? ((replacedRow.params as CardRunParams | undefined) ?? null)
      : null;
  const reset = options.reset === true || replacedRow?.reset === true;
  const refresh = options.refresh === true || replaced?.refresh === true;
  const metadataOnly =
    !refresh &&
    options.metadataOnly === true &&
    (!replaced || replaced.metadataOnly === true);
  const narrowed = (params?: {
    archiveOnly?: boolean;
    articleOnly?: boolean;
  }) => params?.archiveOnly === true || params?.articleOnly === true;
  const narrow =
    !(reset || metadataOnly) &&
    narrowed(options) &&
    (!replaced || narrowed(replaced));
  const archiveOnly =
    narrow && (options.archiveOnly === true || replaced?.archiveOnly === true);
  const articleOnly = narrow && !archiveOnly;
  const rev = (card.processingRev ?? 0) + 1;
  yield* ctx.docs.patch(cards, cardId, { processingRev: rev });
  const instanceId = cardProcessingInstanceId(cardId, rev);
  yield* insertDispatch(ctx, {
    cardId,
    delayMs: options.delayMs,
    instanceId,
    key: `card:${cardId}`,
    kind: "cardProcessing",
    params: {
      cardId,
      rev,
      ...(archiveOnly ? { archiveOnly: true as const } : {}),
      ...(articleOnly ? { articleOnly: true as const } : {}),
      ...(metadataOnly ? { metadataOnly: true as const } : {}),
      ...(refresh ? { refresh: true as const } : {}),
    },
    rev,
    ...(reset ? { reset: true as const } : {}),
  });
  return { instanceId, rev };
});

export const pendingCardRuns = (
  ctx: Pick<WriteContext, "docs">,
  cardId: string
) =>
  ctx.docs.all<DispatchDoc>(
    workflowDispatches,
    ctx.docs
      .sql`WHERE key = ${`card:${cardId}`} AND state = ${"pending"} ORDER BY created_at, creation_time`
  );
