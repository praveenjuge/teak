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
import { z } from "zod";
import { dispatchVaultItems, runEndings } from "../../coreBackground";
import {
  type DispatchItem,
  MAX_DISPATCH_ITEMS,
  type WorkflowName,
} from "../../protocol";
import { workflowDispatches } from "../vault/schema";
import type { WriteContext } from "../writes/context";
import { insertDispatch } from "../writes/outbox";
import type { BackgroundContext } from "./context";
import { port } from "./ports";

// The vault's outbox dispatcher, run by the vault's alarm. Writes record their
// outside work as `workflow_dispatches` rows in their own transaction
// (src/writes/outbox.ts); when a row comes due, the alarm claims it, hands it
// to the Core Worker (`dispatchVaultItems`), and settles it from the
// answer. A run reports its end through
// `completeDispatch`, and runs that stay silent past their kind's
// limit are looked up (`reconcileStaleRuns`). Each kind declares, beside its
// domain code, how it is sent and settled (`DispatchKindSpec`); kinds only
// the backend records (an edge identity to purge, a deleted account's vectors) are
// `call`s the vault makes itself, and its delayed writes (`ctx.later`) are
// `task`s it runs in the claim.

export type DispatchRow = Doc<"workflowDispatches">;

/** How the dispatcher sends and settles one kind of row. */
export type DispatchKindSpec = {
  /** A run that died, or a dispatch that gave up. */
  onFailure?: (ctx: WriteContext, row: DispatchRow, error: string) => void;
} & (
  | {
      delivery: "workflow";
      /** Whatever ran, once the Worker reports the instance finished. */
      onRunEnded?: (
        ctx: WriteContext,
        row: DispatchRow,
        status: "complete" | "errored"
      ) => void;
      /**
       * When the row comes due, before it is sent: `skip` settles a row
       * that no longer needs its run; `terminate` names the instances the
       * new run replaces.
       */
      prepare?: (
        ctx: WriteContext,
        row: DispatchRow
      ) => { skip: string } | { terminate: string[] };
      /** How long a sent run may stay silent before it is looked up. */
      staleAfterMs: number;
      workflow: WorkflowName;
    }
  | {
      /**
       * How long after it is sent a deletion counts as delivered when the
       * flush that sent it never heard back.
       */
      deliveredAfterMs: number;
      delivery: "delete-objects";
    }
  | { delivery: "analytics-event" }
  | {
      /** The backend's own: the vault does the work itself when it is due. */
      delivery: "call";
      run: (bg: BackgroundContext, row: DispatchRow) => Promise<void>;
    }
  | {
      /**
       * A vault write (`ctx.later`): it runs in the write that claims its
       * row and removes it, so it runs once. One that throws is rolled
       * back, logged and dropped.
       */
      delivery: "task";
      run: (ctx: WriteContext, row: DispatchRow) => void;
    }
);

const kinds = new Map<string, DispatchKindSpec>();

/**
 * Declares how a kind of row is sent and settled; each domain registers its
 * kinds once, at module load (src/background/kinds.ts imports them all).
 */
export const registerDispatchKind = (kind: string, spec: DispatchKindSpec) => {
  if (kinds.has(kind)) {
    throw new Error(`dispatch kind registered twice: ${kind}`);
  }
  kinds.set(kind, spec);
};

/** The spec of a row's kind; null for a kind nothing registered. */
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
/** How many rounds one alarm flushes before it re-arms. */
const FLUSH_ROUNDS = 10;
/**
 * A `call` the vault started and never settled (its execution was cut off)
 * is retried this long after it was sent.
 */
const CALL_LEASE_MS = 10 * 60 * 1000;
/** A checked run that still runs is looked up again this much later. */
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

/** The outbox rows `where` matches, due first. */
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

/**
 * Runs a `task` row in the caller's write and removes it. A task that
 * throws is rolled back, logged and dropped.
 */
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

/** A row the claim handed over: a dispatch item, or a call to make. */
type Claimed =
  | { id: string; item: DispatchItem; kind: "item" }
  | { id: string; kind: "call"; row: DispatchRow };

/** `claimRow`: settles a due row and says what to send for it. */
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

/** `claim`: the due rows, settled for sending, oldest first. */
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

/** A run that died, or a dispatch that gave up, goes to its kind's handler. */
const handleRunFailure = (
  ctx: WriteContext,
  row: DispatchRow,
  error: string
) => {
  dispatchSpecFor(row.kind)?.onFailure?.(ctx, row, error);
};

/** `release`: sent rows that didn't land go back with a backoff. */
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

/** `markDelivered`: rows whose work is done once handed over. */
const markDelivered = (ctx: WriteContext, ids: string[]) => {
  for (const id of ids) {
    const row = ctx.docs.get<DispatchRow>(workflowDispatches, id);
    if (row?.state === "sent") {
      patchRow(ctx, id, { finishedAt: ctx.now, state: "done" });
    }
  }
};

/** Sends the claimed items in one call and settles each from the answer. */
const sendItems = async (
  bg: BackgroundContext,
  claimed: Extract<Claimed, { kind: "item" }>[]
) => {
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
  let failed: string[];
  let delivered: string[] = [];
  let error = "dispatch_rejected";
  try {
    const { results } = await dispatchVaultItems(
      bg.env,
      bg.teakUserId,
      claimed.map(({ item }) => item)
    );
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
  } catch (caught) {
    failed = retryable();
    error = errorText(caught);
  }
  await bg.write((ctx) => {
    markDelivered(ctx, delivered);
    release(ctx, failed, error);
  });
};

/** Runs each claimed call; one that throws is retried like a send. */
const runCalls = async (
  bg: BackgroundContext,
  claimed: Extract<Claimed, { kind: "call" }>[]
) => {
  for (const { id, row } of claimed) {
    const spec = dispatchSpecFor(row.kind);
    try {
      if (spec?.delivery !== "call") {
        throw new Error("not_a_call");
      }
      await spec.run(bg, row);
      await bg.write((ctx) => {
        markDelivered(ctx, [id]);
      });
    } catch (error) {
      await bg.write((ctx) => {
        release(ctx, [id], errorText(error));
      });
    }
  }
};

/**
 * `flush`: hands every due row to the Core Worker, a page at a time, and
 * settles them. The alarm runs it; rows left over wait for the next.
 */
/** `call` rows sent before the lease ran out, whose execution never settled. */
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

export const flushOutbox = async (bg: BackgroundContext): Promise<void> => {
  await bg.write(reclaimInterruptedCalls);
  const captureEvents = Boolean(bg.env.POSTHOG_PROJECT_TOKEN?.trim());
  for (let round = 0; round < FLUSH_ROUNDS; round += 1) {
    const claimed = await bg.write((ctx) => claim(ctx, captureEvents));
    if (claimed.length === 0) {
      return;
    }
    await sendItems(
      bg,
      claimed.filter(
        (entry): entry is Extract<Claimed, { kind: "item" }> =>
          entry.kind === "item"
      )
    );
    await runCalls(
      bg,
      claimed.filter(
        (entry): entry is Extract<Claimed, { kind: "call" }> =>
          entry.kind === "call"
      )
    );
  }
};

/** `complete`: a run's end, reported by the run or found by the reconcile. */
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

/** Sent runs past their kind's silence limit, not looked at for an hour. */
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

/**
 * The Core Worker's reconcile, for this vault: asks how its silent runs
 * ended, completes the finished ones and moves the rest to the back.
 */
export const reconcileStaleRuns = async (bg: BackgroundContext) => {
  const stale = (await bg.write(staleRuns)).slice(0, MAX_DISPATCH_ITEMS);
  if (stale.length === 0) {
    return;
  }
  const endings = await runEndings(
    bg.env,
    stale.map((row) => ({
      instanceId: row.instanceId as string,
      workflow: (workflowSpec(row) as { workflow: string }).workflow,
    }))
  );
  await bg.write((ctx) => {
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
};

/**
 * `pruneFinished`: deletions handed over long ago count as delivered, and
 * settled rows go after a week.
 */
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

/**
 * When the outbox next needs the alarm: its first due row, or the first
 * sent run to fall silent. Null when nothing waits.
 */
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

/** The dispatcher's vault functions, called by runs and their reports. */
export const DISPATCH_PORTS = {
  completeDispatch: port.mutation(
    z.strictObject({
      error: z.string().optional(),
      instanceId: z.string(),
      status: z.enum(["complete", "errored"]),
    }),
    completeRun
  ),
};
