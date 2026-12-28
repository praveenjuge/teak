import type { Doc } from "@teak/api/appApi/model";
import { WORKFLOW_INSTANCE_MISSING } from "@teak/shared/files/cardProcessing";
import { Effect, Result } from "effect";
import type { Fragment } from "effect/sql/Statement";
import { dispatchVaultItems, runEndings } from "../../coreBackground";
import {
  type DispatchItem,
  MAX_DISPATCH_ITEMS,
  type WorkflowName,
} from "../../protocol";
import type { ReadError } from "../reads/appApi";
import { workflowDispatches } from "../vault/schema";
import { outcomeOf, vaultRun } from "../vault/vaultSql";
import type { WriteContext } from "../writes/context";
import { insertDispatch } from "../writes/outbox";
import { causeMessage } from "./causeMessage";
import type { BackgroundContext } from "./context";

export type DispatchRow = Doc<"workflowDispatches">;

export type DispatchKindSpec = {
  onFailure?: (
    ctx: WriteContext,
    row: DispatchRow,
    error: string
  ) => Effect.Effect<void, ReadError>;
} & (
  | {
      delivery: "workflow";
      onRunEnded?: (
        ctx: WriteContext,
        row: DispatchRow,
        status: "complete" | "errored"
      ) => Effect.Effect<void, ReadError>;
      prepare?: (
        ctx: WriteContext,
        row: DispatchRow
      ) => Effect.Effect<{ skip: string } | { terminate: string[] }, ReadError>;
      /** The run is short enough to try at once, without a Workflow. */
      quick?: (
        ctx: WriteContext,
        row: DispatchRow
      ) => Effect.Effect<boolean, ReadError>;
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
      ) => Effect.Effect<void, unknown>;
    }
  | {
      delivery: "task";
      run: (
        ctx: WriteContext,
        row: DispatchRow
      ) => Effect.Effect<unknown, ReadError>;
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

registerDispatchKind("analyticsEvent", { delivery: "analytics-event" });

// Keys a deletion gave up on are queued again this much later, so a Worker
// outage longer than the retries delays a deletion instead of leaking it.
const DEAD_LETTER_RETRY_MS = 24 * 60 * 60 * 1000;

registerDispatchKind("deleteObjects", {
  deliveredAfterMs: 60 * 60 * 1000,
  delivery: "delete-objects",
  onFailure: Effect.fnUntraced(function* (ctx, row) {
    yield* insertDispatch(ctx, {
      delayMs: DEAD_LETTER_RETRY_MS,
      key: "deleteObjects",
      keys: row.keys ?? [],
      kind: "deleteObjects",
    });
  }),
});

export const DISPATCH_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_DISPATCH_ATTEMPTS = 20;
const FLUSH_ROUNDS = 10;
const CALL_LEASE_MS = 10 * 60 * 1000;
/** A quick run is over well within this; one still open was lost. */
const QUICK_STALE_MS = 90_000;
/** Quick runs one flush starts; the rest of a big batch goes to Workflows. */
const MAX_QUICK_RUNS = 10;
const RECONCILE_EVERY_MS = 60 * 60 * 1000;

const retryDelayMs = (attempts: number) =>
  Math.min(60 * 60 * 1000, 30_000 * 2 ** Math.max(0, attempts - 1));

const patchRow = Effect.fnUntraced(function* (
  ctx: WriteContext,
  id: string,
  fields: Partial<DispatchRow>
) {
  yield* ctx.docs.patch(workflowDispatches, id, fields);
});

const readRows = (
  ctx: Pick<WriteContext, "docs">,
  where: Fragment,
  limit: number
) =>
  ctx.docs.all<DispatchRow>(
    workflowDispatches,
    ctx.docs
      .sql`WHERE ${where} ORDER BY not_before, creation_time LIMIT ${limit}`
  );

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const runTask = Effect.fnUntraced(function* (
  ctx: WriteContext,
  row: DispatchRow,
  spec: Extract<DispatchKindSpec, { delivery: "task" }>
) {
  yield* ctx.docs.delete(workflowDispatches, row._id);
  const attempt = yield* outcomeOf(ctx.savepoint(spec.run(ctx, row)));
  if (Result.isFailure(attempt)) {
    yield* Effect.logError("[vault] task failed", {
      error: errorText(attempt.failure),
      kind: row.kind,
    });
  }
});

const paramsOf = (row: DispatchRow) =>
  (row.params as Record<string, unknown> | undefined) ?? {};

const staleAfterMs = (row: DispatchRow, spec: { staleAfterMs: number }) =>
  paramsOf(row).quick === true ? QUICK_STALE_MS : spec.staleAfterMs;

type Claimed =
  | { id: string; item: DispatchItem; kind: "item" }
  | { id: string; kind: "call"; row: DispatchRow };

const claimRow = Effect.fnUntraced(function* (
  ctx: WriteContext,
  row: DispatchRow,
  captureEvents: boolean,
  quickAllowed: boolean
): Effect.fn.Return<Claimed | null, ReadError> {
  const spec = dispatchSpecFor(row.kind);
  if (!spec) {
    yield* patchRow(ctx, row._id, {
      error: "unknown_dispatch_kind",
      finishedAt: ctx.now,
      state: "failed",
    });
    return null;
  }
  if (spec.delivery === "analytics-event") {
    yield* ctx.docs.delete(workflowDispatches, row._id);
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
    yield* runTask(ctx, row, spec);
    return null;
  }
  if (spec.delivery === "delete-objects" || spec.delivery === "call") {
    yield* patchRow(ctx, row._id, {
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
    ? yield* spec.prepare(ctx, row)
    : { terminate: [] as string[] };
  if ("skip" in prepared) {
    yield* patchRow(ctx, row._id, {
      error: prepared.skip,
      finishedAt: ctx.now,
      state: "done",
    });
    return null;
  }
  // Only a run's first try is quick, and only with no earlier run to stop:
  // whatever it can't finish goes back in the outbox and gets a Workflow.
  const { quick: _wasQuick, ...params } = paramsOf(row);
  const quick =
    quickAllowed &&
    (row.attempts ?? 0) === 0 &&
    prepared.terminate.length === 0 &&
    spec.quick !== undefined &&
    (yield* spec.quick(ctx, row));
  yield* patchRow(ctx, row._id, {
    attempts: (row.attempts ?? 0) + 1,
    lastReconciledAt: undefined,
    params: (quick
      ? { ...params, quick: true }
      : params) as DispatchRow["params"],
    ...(row.reset ? { reset: undefined } : {}),
    sentAt: ctx.now,
    state: "sent",
  });
  return {
    id: row._id,
    item: {
      id: row.instanceId as string,
      params,
      ...(quick ? { quick: true as const } : {}),
      ...(prepared.terminate.length > 0
        ? { terminate: prepared.terminate }
        : {}),
      type: "workflow",
      workflow: spec.workflow,
    },
    kind: "item",
  };
});

const claim = Effect.fnUntraced(function* (
  ctx: WriteContext,
  captureEvents: boolean
): Effect.fn.Return<Claimed[], ReadError> {
  const rows = yield* readRows(
    ctx,
    ctx.docs.sql`state = ${"pending"} AND not_before <= ${ctx.now}`,
    MAX_DISPATCH_ITEMS
  );
  const found: Claimed[] = [];
  let quickRuns = 0;
  for (const row of rows) {
    const claimed = yield* claimRow(
      ctx,
      row,
      captureEvents,
      quickRuns < MAX_QUICK_RUNS
    );
    if (!claimed) {
      continue;
    }
    if (
      claimed.kind === "item" &&
      claimed.item.type === "workflow" &&
      claimed.item.quick
    ) {
      quickRuns += 1;
    }
    found.push(claimed);
  }
  return found;
});

const handleRunFailure = Effect.fnUntraced(function* (
  ctx: WriteContext,
  row: DispatchRow,
  error: string
) {
  const spec = dispatchSpecFor(row.kind);
  if (spec?.onFailure) {
    yield* spec.onFailure(ctx, row, error);
  }
});

const release = Effect.fnUntraced(function* (
  ctx: WriteContext,
  ids: string[],
  error: string
) {
  for (const id of ids) {
    const row = yield* ctx.docs.get<DispatchRow>(workflowDispatches, id);
    if (row?.state !== "sent") {
      continue;
    }
    const attempts = row.attempts ?? 1;
    if (attempts >= MAX_DISPATCH_ATTEMPTS) {
      yield* patchRow(ctx, id, {
        error: `dispatch_failed:${error}`.slice(0, 300),
        finishedAt: ctx.now,
        state: "failed",
      });
      yield* Effect.logError("[dispatch] dead-lettered", {
        attempts,
        error: error.slice(0, 200),
        kind: row.kind,
      });
      yield* handleRunFailure(ctx, row, "dispatch_failed");
      continue;
    }
    yield* patchRow(ctx, id, {
      error: error.slice(0, 300),
      notBefore: ctx.now + retryDelayMs(attempts),
      state: "pending",
    });
  }
});

const markDelivered = Effect.fnUntraced(function* (
  ctx: WriteContext,
  ids: string[]
) {
  for (const id of ids) {
    const row = yield* ctx.docs.get<DispatchRow>(workflowDispatches, id);
    if (row?.state === "sent") {
      yield* patchRow(ctx, id, { finishedAt: ctx.now, state: "done" });
    }
  }
});

const sendItems = Effect.fnUntraced(function* (
  bg: BackgroundContext,
  claimed: Extract<Claimed, { kind: "item" }>[]
) {
  if (claimed.length === 0) {
    return;
  }
  const retryable = (accepted?: Set<number>) =>
    claimed
      .filter(
        ({ item }, index) =>
          item.type !== "analytics-event" && !accepted?.has(index)
      )
      .map(({ id }) => id);
  const sent = yield* dispatchVaultItems(
    bg.env,
    bg.teakUserId,
    claimed.map(({ item }) => item)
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
  // Nothing to write down for events, and a write that fails here would
  // stop the send beside this one.
  if (delivered.length === 0 && failed.length === 0) {
    return;
  }
  yield* bg.writing(
    Effect.fnUntraced(function* (ctx) {
      yield* markDelivered(ctx, delivered);
      yield* release(ctx, failed, error);
    })
  );
});

/** Calls made side by side, so one photo of many doesn't wait for the rest. */
const CALL_CONCURRENCY = 5;

const runCalls = (
  bg: BackgroundContext,
  claimed: Extract<Claimed, { kind: "call" }>[]
) =>
  Effect.forEach(
    claimed,
    ({ id, row }) =>
      Effect.gen(function* () {
        const spec = dispatchSpecFor(row.kind);
        if (spec?.delivery !== "call") {
          return yield* Effect.fail(new Error("not_a_call"));
        }
        yield* Effect.suspend(() => spec.run(bg, row));
        yield* bg.writing((ctx) => markDelivered(ctx, [id]));
      }).pipe(
        Effect.catchCause((cause) =>
          bg.writing((ctx) => release(ctx, [id], causeMessage(cause)))
        )
      ),
    { concurrency: CALL_CONCURRENCY, discard: true }
  );

const reclaimInterruptedCalls = Effect.fnUntraced(function* (
  ctx: WriteContext
) {
  const interrupted = (yield* readRows(
    ctx,
    ctx.docs.sql`state = ${"sent"} AND sent_at < ${ctx.now - CALL_LEASE_MS}`,
    MAX_DISPATCH_ITEMS
  )).filter((row) => dispatchSpecFor(row.kind)?.delivery === "call");
  yield* release(
    ctx,
    interrupted.map((row) => row._id),
    "interrupted"
  );
});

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
    const items = claimed.filter(
      (entry): entry is Extract<Claimed, { kind: "item" }> =>
        entry.kind === "item"
    );
    const isEvent = ({ item }: (typeof items)[number]) =>
      item.type === "analytics-event";
    // Events go on their own, so what happened to the runs and deletions is
    // written down at once: a restart while PostHog is slow must not lose a
    // refused deletion.
    yield* Effect.all(
      [
        sendItems(
          bg,
          items.filter((entry) => !isEvent(entry))
        ),
        sendItems(bg, items.filter(isEvent)),
      ],
      { concurrency: "unbounded", discard: true }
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

export const completeRun = Effect.fnUntraced(function* (
  ctx: WriteContext,
  {
    error,
    instanceId,
    status,
  }: { error?: string; instanceId: string; status: "complete" | "errored" }
) {
  const row = (yield* ctx.docs.all<DispatchRow>(
    workflowDispatches,
    ctx.docs.sql`WHERE instance_id = ${instanceId} LIMIT 10`
  )).find(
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
    yield* patchRow(ctx, row._id, {
      error: WORKFLOW_INSTANCE_MISSING,
      notBefore: ctx.now,
      state: "pending",
    });
    return null;
  }
  yield* patchRow(ctx, row._id, {
    finishedAt: ctx.now,
    state: status === "complete" ? "done" : "failed",
    ...(error ? { error: error.slice(0, 300) } : {}),
  });
  if (status === "errored") {
    yield* handleRunFailure(ctx, row, "workflow_failed");
  }
  const spec = dispatchSpecFor(row.kind);
  if (spec?.delivery === "workflow" && spec.onRunEnded) {
    yield* spec.onRunEnded(ctx, row, status);
  }
  return null;
});

const workflowSpec = (row: DispatchRow) => {
  const spec = dispatchSpecFor(row.kind);
  return spec?.delivery === "workflow" && row.instanceId ? spec : null;
};

const staleRuns = Effect.fnUntraced(function* (
  ctx: WriteContext
): Effect.fn.Return<DispatchRow[]> {
  return (yield* readRows(
    ctx,
    ctx.docs
      .sql`state = ${"sent"} AND (last_reconciled_at IS NULL OR last_reconciled_at < ${ctx.now - RECONCILE_EVERY_MS})`,
    1000
  )).filter((row) => {
    const spec = workflowSpec(row);
    return (
      spec !== null &&
      (row.sentAt ?? ctx.now) < ctx.now - staleAfterMs(row, spec)
    );
  });
});

export const staleRunsReconcile = Effect.fn("staleRunsReconcile")(function* (
  bg: BackgroundContext
) {
  const stale = (yield* bg.writing(staleRuns)).slice(0, MAX_DISPATCH_ITEMS);
  if (stale.length === 0) {
    return;
  }
  const endings = yield* runEndings(
    bg.env,
    stale.map((row) => ({
      instanceId: row.instanceId as string,
      workflow: (workflowSpec(row) as { workflow: string }).workflow,
    }))
  );
  yield* bg.writing(
    Effect.fnUntraced(function* (ctx) {
      const open: string[] = [];
      for (const ending of endings) {
        if (ending.status === "running") {
          open.push(ending.instanceId);
          continue;
        }
        yield* completeRun(ctx, {
          instanceId: ending.instanceId,
          status: ending.status,
          ...(ending.status === "errored" ? { error: ending.error } : {}),
        });
      }
      for (const row of stale) {
        if (open.includes(row.instanceId as string)) {
          yield* patchRow(ctx, row._id, { lastReconciledAt: ctx.now });
        }
      }
    })
  );
});

export const pruneOutbox = Effect.fnUntraced(function* (ctx: WriteContext) {
  const sentDeletes = yield* ctx.docs.all<DispatchRow>(
    workflowDispatches,
    ctx.docs
      .sql`WHERE kind = ${"deleteObjects"} AND state = ${"sent"} AND sent_at < ${ctx.now - 60 * 60 * 1000} LIMIT 200`
  );
  yield* markDelivered(
    ctx,
    sentDeletes.map((row) => row._id)
  );
  yield* vaultRun(
    ctx.vault
      .sql`DELETE FROM workflow_dispatches WHERE state IN ('done', 'failed') AND finished_at < ${ctx.now - DISPATCH_RETENTION_MS}`
  );
});

export const nextDispatchAt = Effect.fnUntraced(function* (
  ctx: Pick<WriteContext, "docs">
): Effect.fn.Return<number | null> {
  const [due] = yield* readRows(ctx, ctx.docs.sql`state = ${"pending"}`, 1);
  const sent = yield* readRows(ctx, ctx.docs.sql`state = ${"sent"}`, 1000);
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
        (row.sentAt ?? 0) + staleAfterMs(row, spec),
        (row.lastReconciledAt ?? 0) + RECONCILE_EVERY_MS
      ),
    ];
  });
  const times = [due?.notBefore, ...checks].filter(
    (at): at is number => typeof at === "number"
  );
  return times.length > 0 ? Math.min(...times) : null;
});
