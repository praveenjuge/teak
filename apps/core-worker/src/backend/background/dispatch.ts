import { WORKFLOW_INSTANCE_MISSING } from "@teak/shared/files/cardProcessing";
import type { Doc } from "@teak/shared/model";
import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  or,
  type SQL,
} from "drizzle-orm";
import { Effect, Result } from "effect";
import { dispatchVaultItems, runEndings } from "../../coreBackground";
import {
  type DispatchItem,
  MAX_DISPATCH_ITEMS,
  type WorkflowName,
} from "../../protocol";
import { workflowDispatches } from "../vault/schema";
import type { WriteContext } from "../writes/context";
import { insertDispatch } from "../writes/outbox";
import { causeMessage, runRejectingAsThrown } from "./causeMessage";
import type { BackgroundContext } from "./context";

export type DispatchRow = Doc<"workflowDispatches">;

export type DispatchKindSpec = {
  onFailure?: (ctx: WriteContext, row: DispatchRow, error: string) => void;
} & (
  | {
      delivery: "workflow";
      onRunEnded?: (
        ctx: WriteContext,
        row: DispatchRow,
        status: "complete" | "errored"
      ) => void;
      prepare?: (
        ctx: WriteContext,
        row: DispatchRow
      ) => { skip: string } | { terminate: string[] };
      staleAfterMs: number;
      workflow: WorkflowName;
    }
  | {
      deliveredAfterMs: number;
      delivery: "delete-objects";
    }
  | { delivery: "analytics-event" }
  | {
      delivery: "call";
      run: (
        bg: BackgroundContext,
        row: DispatchRow
      ) => Promise<void> | Effect.Effect<void, unknown>;
    }
  | {
      delivery: "task";
      run: (ctx: WriteContext, row: DispatchRow) => void;
    }
);

const kinds = new Map<string, DispatchKindSpec>();

export const registerDispatchKind = (kind: string, spec: DispatchKindSpec) => {
  if (kinds.has(kind)) {
    throw new Error(`dispatch kind registered twice: ${kind}`);
  }
  kinds.set(kind, spec);
};

export const dispatchSpecFor = (kind: string): DispatchKindSpec | null =>
  kinds.get(kind) ?? null;

// Best effort, like an event an action sends itself: the row goes when it
// is handed over, so delivery needs no second write.
registerDispatchKind("analyticsEvent", { delivery: "analytics-event" });

// Keys a deletion gave up on are queued again this much later, so a Worker
// outage longer than the retries delays a deletion instead of leaking it.
const DEAD_LETTER_RETRY_MS = 24 * 60 * 60 * 1000;

registerDispatchKind("deleteObjects", {
  deliveredAfterMs: 60 * 60 * 1000,
  delivery: "delete-objects",
  onFailure: (ctx, row) => {
    insertDispatch(ctx, {
      delayMs: DEAD_LETTER_RETRY_MS,
      key: "deleteObjects",
      keys: row.keys ?? [],
      kind: "deleteObjects",
    });
  },
});

export const DISPATCH_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_DISPATCH_ATTEMPTS = 20;
const FLUSH_ROUNDS = 10;
const CALL_LEASE_MS = 10 * 60 * 1000;
const RECONCILE_EVERY_MS = 60 * 60 * 1000;

const retryDelayMs = (attempts: number) =>
  Math.min(60 * 60 * 1000, 30_000 * 2 ** Math.max(0, attempts - 1));

const patchRow = (
  ctx: WriteContext,
  id: string,
  fields: Partial<DispatchRow>
) => {
  ctx.docs.patch(workflowDispatches, id, fields);
};

const readRows = (
  ctx: Pick<WriteContext, "docs">,
  where: SQL | undefined,
  limit: number
) =>
  ctx.docs.decode<DispatchRow>(
    workflowDispatches,
    ctx.docs
      .select(workflowDispatches)
      .where(where)
      .orderBy(
        asc(workflowDispatches.notBefore),
        asc(workflowDispatches.creationTime)
      )
      .limit(limit)
      .values()
  );

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const runTask = (
  ctx: WriteContext,
  row: DispatchRow,
  spec: Extract<DispatchKindSpec, { delivery: "task" }>
) => {
  ctx.docs.delete(workflowDispatches, row._id);
  try {
    ctx.savepoint(() => spec.run(ctx, row));
  } catch (error) {
    console.error("[vault] task failed", {
      error: errorText(error),
      kind: row.kind,
    });
  }
};

type Claimed =
  | { id: string; item: DispatchItem; kind: "item" }
  | { id: string; kind: "call"; row: DispatchRow };

const claimRow = (
  ctx: WriteContext,
  row: DispatchRow,
  captureEvents: boolean
): Claimed | null => {
  const spec = dispatchSpecFor(row.kind);
  if (!spec) {
    patchRow(ctx, row._id, {
      error: "unknown_dispatch_kind",
      finishedAt: ctx.now,
      state: "failed",
    });
    return null;
  }
  if (spec.delivery === "analytics-event") {
    ctx.docs.delete(workflowDispatches, row._id);
    // Without capture, the event is dropped.
    return captureEvents && row.params
      ? {
          id: row._id,
          item: {
            ...(row.params as Omit<
              Extract<DispatchItem, { type: "analytics-event" }>,
              "type"
            >),
            type: "analytics-event",
          },
          kind: "item",
        }
      : null;
  }
  if (spec.delivery === "task") {
    runTask(ctx, row, spec);
    return null;
  }
  if (spec.delivery === "delete-objects" || spec.delivery === "call") {
    patchRow(ctx, row._id, {
      attempts: (row.attempts ?? 0) + 1,
      sentAt: ctx.now,
      state: "sent",
    });
    return spec.delivery === "call"
      ? { id: row._id, kind: "call", row }
      : {
          id: row._id,
          item: { keys: row.keys ?? [], type: "delete-objects" },
          kind: "item",
        };
  }
  const prepared = spec.prepare
    ? spec.prepare(ctx, row)
    : { terminate: [] as string[] };
  if ("skip" in prepared) {
    patchRow(ctx, row._id, {
      error: prepared.skip,
      finishedAt: ctx.now,
      state: "done",
    });
    return null;
  }
  patchRow(ctx, row._id, {
    attempts: (row.attempts ?? 0) + 1,
    lastReconciledAt: undefined,
    ...(row.reset ? { reset: undefined } : {}),
    sentAt: ctx.now,
    state: "sent",
  });
  return {
    id: row._id,
    item: {
      id: row.instanceId as string,
      params: (row.params as Record<string, unknown> | undefined) ?? {},
      ...(prepared.terminate.length > 0
        ? { terminate: prepared.terminate }
        : {}),
      type: "workflow",
      workflow: spec.workflow,
    },
    kind: "item",
  };
};

const claim = (ctx: WriteContext, captureEvents: boolean): Claimed[] => {
  const rows = readRows(
    ctx,
    and(
      eq(workflowDispatches.state, "pending"),
      lte(workflowDispatches.notBefore, ctx.now)
    ),
    MAX_DISPATCH_ITEMS
  );
  return rows.flatMap((row) => {
    const claimed = claimRow(ctx, row, captureEvents);
    return claimed ? [claimed] : [];
  });
};

const handleRunFailure = (
  ctx: WriteContext,
  row: DispatchRow,
  error: string
) => {
  dispatchSpecFor(row.kind)?.onFailure?.(ctx, row, error);
};

const release = (ctx: WriteContext, ids: string[], error: string) => {
  for (const id of ids) {
    const row = ctx.docs.get<DispatchRow>(workflowDispatches, id);
    if (row?.state !== "sent") {
      continue;
    }
    const attempts = row.attempts ?? 1;
    if (attempts >= MAX_DISPATCH_ATTEMPTS) {
      patchRow(ctx, id, {
        error: `dispatch_failed:${error}`.slice(0, 300),
        finishedAt: ctx.now,
        state: "failed",
      });
      console.error("[dispatch] dead-lettered", {
        attempts,
        error: error.slice(0, 200),
        kind: row.kind,
      });
      handleRunFailure(ctx, row, "dispatch_failed");
      continue;
    }
    patchRow(ctx, id, {
      error: error.slice(0, 300),
      notBefore: ctx.now + retryDelayMs(attempts),
      state: "pending",
    });
  }
};

const markDelivered = (ctx: WriteContext, ids: string[]) => {
  for (const id of ids) {
    const row = ctx.docs.get<DispatchRow>(workflowDispatches, id);
    if (row?.state === "sent") {
      patchRow(ctx, id, { finishedAt: ctx.now, state: "done" });
    }
  }
};

/** A Promise from code that isn't on Effect yet, failing with what it threw. */
const attempt = <A>(run: () => PromiseLike<A>) =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(run),
    catch: (e) => e,
  });

const sendItems = Effect.fnUntraced(function* (
  bg: BackgroundContext,
  claimed: Extract<Claimed, { kind: "item" }>[]
) {
  if (claimed.length === 0) {
    return;
  }
  // Claiming removed the analytics rows, so only the rest can be retried.
  const retryable = (accepted?: Set<number>) =>
    claimed
      .filter(
        ({ item }, index) =>
          item.type !== "analytics-event" && !accepted?.has(index)
      )
      .map(({ id }) => id);
  const sent = yield* attempt(() =>
    dispatchVaultItems(
      bg.env,
      bg.teakUserId,
      claimed.map(({ item }) => item)
    )
  ).pipe(Effect.result);
  let failed: string[];
  let delivered: string[] = [];
  let error = "dispatch_rejected";
  if (Result.isSuccess(sent)) {
    const { results } = sent.success;
    const accepted = new Set(
      results.filter((result) => result.ok).map((result) => result.index)
    );
    failed = retryable(accepted);
    delivered = claimed
      .filter(
        ({ item }, index) =>
          accepted.has(index) && item.type === "delete-objects"
      )
      .map(({ id }) => id);
    error = results.find((result) => !result.ok)?.error ?? error;
  } else {
    failed = retryable();
    error = errorText(sent.failure);
  }
  yield* bg.writing((ctx) => {
    markDelivered(ctx, delivered);
    release(ctx, failed, error);
  });
});

const runCalls = Effect.fnUntraced(function* (
  bg: BackgroundContext,
  claimed: Extract<Claimed, { kind: "call" }>[]
) {
  for (const { id, row } of claimed) {
    const spec = dispatchSpecFor(row.kind);
    yield* Effect.gen(function* () {
      if (spec?.delivery !== "call") {
        return yield* Effect.fail(new Error("not_a_call"));
      }
      yield* Effect.suspend(() => {
        const ran = spec.run(bg, row);
        return Effect.isEffect(ran) ? ran : attempt(() => ran);
      });
      yield* bg.writing((ctx) => {
        markDelivered(ctx, [id]);
      });
    }).pipe(
      Effect.catchCause((cause) =>
        bg.writing((ctx) => {
          release(ctx, [id], causeMessage(cause));
        })
      )
    );
  }
});

const reclaimInterruptedCalls = (ctx: WriteContext) => {
  const interrupted = readRows(
    ctx,
    and(
      eq(workflowDispatches.state, "sent"),
      lt(workflowDispatches.sentAt, ctx.now - CALL_LEASE_MS)
    ),
    MAX_DISPATCH_ITEMS
  ).filter((row) => dispatchSpecFor(row.kind)?.delivery === "call");
  release(
    ctx,
    interrupted.map((row) => row._id),
    "interrupted"
  );
};

/** Sends the outbox's due items and runs its due calls, a few rounds. */
export const outboxFlush = Effect.fn("outboxFlush")(function* (
  bg: BackgroundContext
) {
  yield* bg.writing(reclaimInterruptedCalls);
  const captureEvents = Boolean(bg.env.POSTHOG_PROJECT_TOKEN?.trim());
  for (let round = 0; round < FLUSH_ROUNDS; round += 1) {
    const claimed = yield* bg.writing((ctx) => claim(ctx, captureEvents));
    if (claimed.length === 0) {
      return;
    }
    yield* sendItems(
      bg,
      claimed.filter(
        (entry): entry is Extract<Claimed, { kind: "item" }> =>
          entry.kind === "item"
      )
    );
    yield* runCalls(
      bg,
      claimed.filter(
        (entry): entry is Extract<Claimed, { kind: "call" }> =>
          entry.kind === "call"
      )
    );
  }
});

/** `outboxFlush` as a Promise: it rejects as a write threw. */
export const flushOutbox = (bg: BackgroundContext): Promise<void> =>
  runRejectingAsThrown(outboxFlush(bg));

export const completeRun = (
  ctx: WriteContext,
  {
    error,
    instanceId,
    status,
  }: { error?: string; instanceId: string; status: "complete" | "errored" }
) => {
  const row = ctx.docs
    .decode<DispatchRow>(
      workflowDispatches,
      ctx.docs
        .select(workflowDispatches)
        .where(eq(workflowDispatches.instanceId, instanceId))
        .limit(10)
        .values()
    )
    .find(
      (candidate) => candidate.state === "pending" || candidate.state === "sent"
    );
  if (!row) {
    return null;
  }
  if (
    error === WORKFLOW_INSTANCE_MISSING &&
    row.state === "sent" &&
    (row.attempts ?? 1) < MAX_DISPATCH_ATTEMPTS
  ) {
    patchRow(ctx, row._id, {
      error: WORKFLOW_INSTANCE_MISSING,
      notBefore: ctx.now,
      state: "pending",
    });
    return null;
  }
  patchRow(ctx, row._id, {
    finishedAt: ctx.now,
    state: status === "complete" ? "done" : "failed",
    ...(error ? { error: error.slice(0, 300) } : {}),
  });
  if (status === "errored") {
    handleRunFailure(ctx, row, "workflow_failed");
  }
  const spec = dispatchSpecFor(row.kind);
  if (spec?.delivery === "workflow") {
    spec.onRunEnded?.(ctx, row, status);
  }
  return null;
};

const workflowSpec = (row: DispatchRow) => {
  const spec = dispatchSpecFor(row.kind);
  return spec?.delivery === "workflow" && row.instanceId ? spec : null;
};

const staleRuns = (ctx: WriteContext): DispatchRow[] =>
  readRows(
    ctx,
    and(
      eq(workflowDispatches.state, "sent"),
      or(
        isNull(workflowDispatches.lastReconciledAt),
        lt(workflowDispatches.lastReconciledAt, ctx.now - RECONCILE_EVERY_MS)
      )
    ),
    1000
  ).filter((row) => {
    const spec = workflowSpec(row);
    return (
      spec !== null && (row.sentAt ?? ctx.now) < ctx.now - spec.staleAfterMs
    );
  });

/** Ends the outbox's runs whose workflow ended without reporting. */
export const staleRunsReconcile = Effect.fn("staleRunsReconcile")(function* (
  bg: BackgroundContext
) {
  const stale = (yield* bg.writing(staleRuns)).slice(0, MAX_DISPATCH_ITEMS);
  if (stale.length === 0) {
    return;
  }
  const endings = yield* attempt(() =>
    runEndings(
      bg.env,
      stale.map((row) => ({
        instanceId: row.instanceId as string,
        workflow: (workflowSpec(row) as { workflow: string }).workflow,
      }))
    )
  );
  yield* bg.writing((ctx) => {
    const open: string[] = [];
    for (const ending of endings) {
      if (ending.status === "running") {
        open.push(ending.instanceId);
        continue;
      }
      completeRun(ctx, {
        instanceId: ending.instanceId,
        status: ending.status,
        ...(ending.status === "errored" ? { error: ending.error } : {}),
      });
    }
    for (const row of stale) {
      if (open.includes(row.instanceId as string)) {
        patchRow(ctx, row._id, { lastReconciledAt: ctx.now });
      }
    }
  });
});

/** `staleRunsReconcile` as a Promise. */
export const reconcileStaleRuns = (bg: BackgroundContext): Promise<void> =>
  runRejectingAsThrown(staleRunsReconcile(bg));

export const pruneOutbox = (ctx: WriteContext) => {
  const sentDeletes = ctx.docs.decode<DispatchRow>(
    workflowDispatches,
    ctx.docs
      .select(workflowDispatches)
      .where(
        and(
          eq(workflowDispatches.kind, "deleteObjects"),
          eq(workflowDispatches.state, "sent"),
          lt(workflowDispatches.sentAt, ctx.now - 60 * 60 * 1000)
        )
      )
      .limit(200)
      .values()
  );
  markDelivered(
    ctx,
    sentDeletes.map((row) => row._id)
  );
  ctx.vault
    .delete(workflowDispatches)
    .where(
      and(
        inArray(workflowDispatches.state, ["done", "failed"]),
        lt(workflowDispatches.finishedAt, ctx.now - DISPATCH_RETENTION_MS)
      )
    )
    .run();
};

export const nextDispatchAt = (
  ctx: Pick<WriteContext, "docs">
): number | null => {
  const [due] = readRows(ctx, eq(workflowDispatches.state, "pending"), 1);
  const sent = readRows(ctx, eq(workflowDispatches.state, "sent"), 1000);
  const checks = sent.flatMap((row) => {
    const spec = workflowSpec(row);
    if (!spec) {
      // A deletion that never heard back is settled by the prune, and an
      // interrupted call is reclaimed when its lease runs out.
      if (row.kind === "deleteObjects") {
        return [(row.sentAt ?? 0) + 60 * 60 * 1000];
      }
      return dispatchSpecFor(row.kind)?.delivery === "call"
        ? [(row.sentAt ?? 0) + CALL_LEASE_MS]
        : [];
    }
    return [
      Math.max(
        (row.sentAt ?? 0) + spec.staleAfterMs,
        (row.lastReconciledAt ?? 0) + RECONCILE_EVERY_MS
      ),
    ];
  });
  const times = [due?.notBefore, ...checks].filter(
    (at): at is number => typeof at === "number"
  );
  return times.length > 0 ? Math.min(...times) : null;
};
