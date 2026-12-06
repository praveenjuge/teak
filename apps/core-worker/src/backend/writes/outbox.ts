import {
  cardProcessingInstanceId,
  MAX_DISPATCH_DELETE_KEYS,
} from "@teak/files-protocol";
import type {
  ServerEventCatalog,
  ServerEventName,
} from "@teak/shared/analytics";
import type { Doc } from "@teak/shared/model";
import { and, eq } from "drizzle-orm";
import { assertKeyInNamespace } from "../background/core";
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
 * Outside work a write records for later: an edge identity cache entry
 * to drop, a deleted account's vectors and its PostHog person, and a new
 * account's onboarding cards, whose files the Core Worker stores. The vault
 * does these itself when they come due (`call` kinds in
 * src/background/dispatch.ts).
 */
export type TeakApiDispatchKind =
  | "purgeEdgeIdentity"
  | "purgeUserVectors"
  | "deleteAnalyticsPerson"
  | "addOnboardingCards"
  | "anchorPendingHighlights"
  | "cleanupImport"
  | "retryEmailAttachment";

interface NewDispatch {
  cardId?: string;
  delayMs?: number;
  instanceId?: string;
  key: string;
  keys?: string[];
  kind: DispatchDoc["kind"] | TeakApiDispatchKind;
  params?: unknown;
  reset?: true;
  rev?: number;
}

/** `insertDispatch`: one pending row, due after `delayMs`. */
export const insertDispatch = (
  ctx: WriteContext,
  { delayMs = 0, ...fields }: NewDispatch
): string =>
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

/**
 * `ctx.later`: vault task `name` (src/writes/tasks.ts) runs with `args`
 * once `delayMs` has passed; one already overdue runs at the next flush.
 */
export const queueVaultTask = (
  ctx: WriteContext,
  delayMs: number,
  name: string,
  args: unknown
): void => {
  insertDispatch(ctx, {
    delayMs,
    key: `task:${name}`,
    kind: "vaultTask",
    params: { args, name } satisfies VaultTaskParams,
  });
};

/**
 * `queueObjectDeletion`: queues stored objects to delete, in batches the
 * Core Worker takes. Missing and repeated keys are skipped.
 */
export const queueObjectDeletion = (
  ctx: WriteContext,
  keys: string | undefined | readonly (string | undefined)[]
): number => {
  const listed = typeof keys === "object" ? keys : [keys];
  const usable = [
    ...new Set(listed.filter((key): key is string => Boolean(key))),
  ];
  for (const key of usable) {
    assertKeyInNamespace(ctx.env, key);
  }
  for (let i = 0; i < usable.length; i += MAX_DISPATCH_DELETE_KEYS) {
    insertDispatch(ctx, {
      key: "deleteObjects",
      keys: usable.slice(i, i + MAX_DISPATCH_DELETE_KEYS),
      kind: "deleteObjects",
    });
  }
  return usable.length;
};

/**
 * `queueBackendEvent`: one backend analytics event for the Core Worker to
 * send to PostHog. The dispatcher sends it only where capture is on
 * (`POSTHOG_PROJECT_TOKEN`).
 */
export const queueBackendEvent = <Name extends ServerEventName>(
  ctx: WriteContext,
  event: Name,
  distinctId: string | undefined,
  properties: ServerEventCatalog[Name],
  /** Person properties to set with the event (`{ set: { plan } }`). */
  set?: Record<string, unknown>
): void => {
  insertDispatch(ctx, {
    key: "analytics",
    kind: "analyticsEvent",
    params: {
      ...(distinctId ? { distinctId } : {}),
      event,
      properties: { surface: "backend", ...properties },
      ...(set ? { set } : {}),
      timestamp: new Date(ctx.now).toISOString(),
      uuid: crypto.randomUUID(),
    },
  });
};

/** `queueCardOutcome`: `card_created` or `card_create_failed`. */
export const queueCardOutcome = (
  ctx: WriteContext,
  args: {
    cardId?: string;
    cardType?: string;
    errorClass?: string;
    outcome: "success" | "failure";
    source?: string;
    userId?: string;
  }
): void => {
  const properties = {
    card_type: args.cardType ?? "unknown",
    source: args.source ?? "unknown",
  };
  if (args.outcome === "success") {
    queueBackendEvent(ctx, "card_created", args.userId, properties);
  } else {
    queueBackendEvent(ctx, "card_create_failed", args.userId, {
      ...properties,
      error_class: args.errorClass,
    });
  }
};

const runOf = (ctx: WriteContext, card: CardDoc): DispatchDoc | null => {
  const rev = card.processingRev;
  if (!rev) {
    return null;
  }
  const [row] = ctx.docs.decode<DispatchDoc>(
    workflowDispatches,
    ctx.docs
      .select(workflowDispatches)
      .where(
        eq(
          workflowDispatches.instanceId,
          cardProcessingInstanceId(card._id, rev)
        )
      )
      .orderBy(workflowDispatches.creationTime)
      .limit(1)
      .values()
  );
  return row ?? null;
};

/**
 * `isCardRunInFlight`: the card's current run was handed to the Worker and
 * hasn't finished, so a new run would drop its work.
 */
export const isCardRunInFlight = (ctx: WriteContext, card: CardDoc) =>
  runOf(ctx, card)?.state === "sent";

interface CardRunParams {
  archiveOnly?: true;
  articleOnly?: true;
  cardId: string;
  metadataOnly?: true;
  refresh?: true;
  rev: number;
}

/**
 * `queueCardProcessing`: bumps the card's processing revision (which stops
 * any older run's writes) and records the run that processes it. A run that
 * takes over a pending one keeps the work that one asked for.
 */
export const queueCardProcessing = (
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
): { instanceId: string; rev: number } | null => {
  const card = ctx.docs.get<CardDoc>(cards, cardId);
  if (!card) {
    return null;
  }
  const current = runOf(ctx, card);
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
  ctx.docs.patch(cards, cardId, { processingRev: rev });
  const instanceId = cardProcessingInstanceId(cardId, rev);
  insertDispatch(ctx, {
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
};

/** The outbox's pending rows for one card, oldest first (for tests and checks). */
export const pendingCardRuns = (
  ctx: Pick<WriteContext, "docs">,
  cardId: string
) =>
  ctx.docs.decode<DispatchDoc>(
    workflowDispatches,
    ctx.docs
      .select(workflowDispatches)
      .where(
        and(
          eq(workflowDispatches.key, `card:${cardId}`),
          eq(workflowDispatches.state, "pending")
        )
      )
      .orderBy(workflowDispatches.createdAt, workflowDispatches.creationTime)
      .values()
  );
