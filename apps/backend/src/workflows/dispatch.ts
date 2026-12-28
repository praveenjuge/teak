import type { CardProcessingParams } from "@teak/shared/files/cardProcessing";
import { isValidObjectKey } from "@teak/shared/files/storage";
import { Effect, Fiber, Result, Schema } from "effect";
import { tryCall } from "../boundary/call";
import { errorMessage } from "../errors";
import type { CoreOps } from "../index";
import type { InvalidOpInput } from "../ops/opFailure";
import { opInput } from "../ops/opParams";
import {
  type AnalyticsEventItem,
  type DispatchItem,
  type DispatchItemResult,
  type DispatchResult,
  isWorkflowInstanceId,
  isWorkflowName,
  MAX_DISPATCH_DELETE_KEYS,
  MAX_DISPATCH_ITEMS,
  WORKFLOW_BINDINGS,
  type WorkflowBindingName,
  type WorkflowName,
  type WorkflowOriginParams,
} from "../protocol";
import { Queues } from "../services/queues";
import {
  sendBackendEvents,
  type TelemetryEnvVars,
} from "../telemetry/telemetry";
import { isFinishedState } from "./instanceStatus";

export interface ObjectDeletionMessage {
  keys: string[];
}

/** A card-processing run done at once (`runQuickCard`). */
export interface QuickCardRun {
  instanceId: string;
  params: CardProcessingParams & WorkflowOriginParams;
}

export interface WorkflowBindingsEnv
  extends TelemetryEnvVars, Partial<Record<WorkflowBindingName, Workflow>> {
  CORE?: Pick<CoreOps, "runCard">;
  OBJECT_DELETIONS?: Queue<ObjectDeletionMessage>;
}

export const workflowBinding = (
  env: WorkflowBindingsEnv,
  name: WorkflowName
): Workflow | undefined => env[WORKFLOW_BINDINGS[name]];

export const DUPLICATE_INSTANCE_CODES = new Set([10_405, 10_415]);

const EVENT_NAME = /^[a-z][a-z0-9_]{0,99}$/u;
const EVENT_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

const optionalString = (
  value: unknown,
  max: number
): string | null | undefined => {
  if (value === undefined) {
    return;
  }
  return typeof value === "string" && value.length > 0 && value.length <= max
    ? value
    : null;
};

const parseAnalyticsEvent = (
  record: Record<string, unknown>
): AnalyticsEventItem | null => {
  const { event, properties, set, timestamp, uuid } = record;
  const appVersion = optionalString(record.appVersion, 64);
  const distinctId = optionalString(record.distinctId, 200);
  if (
    appVersion === null ||
    distinctId === null ||
    typeof event !== "string" ||
    !EVENT_NAME.test(event) ||
    !isPlainObject(properties) ||
    (set !== undefined && !isPlainObject(set)) ||
    typeof timestamp !== "string" ||
    timestamp.length > 40 ||
    !Number.isFinite(Date.parse(timestamp)) ||
    typeof uuid !== "string" ||
    !EVENT_UUID.test(uuid)
  ) {
    return null;
  }
  return {
    ...(appVersion ? { appVersion } : {}),
    ...(distinctId ? { distinctId } : {}),
    event,
    properties,
    ...(set ? { set } : {}),
    timestamp,
    type: "analytics-event",
    uuid,
  };
};

const parseItem = (record: unknown): DispatchItem | null => {
  if (!isPlainObject(record)) {
    return null;
  }
  if (record.type === "analytics-event") {
    return parseAnalyticsEvent(record);
  }
  if (record.type === "delete-objects") {
    const { keys } = record;
    if (
      !Array.isArray(keys) ||
      keys.length === 0 ||
      keys.length > MAX_DISPATCH_DELETE_KEYS ||
      keys.some((key) => typeof key !== "string" || !isValidObjectKey(key))
    ) {
      return null;
    }
    return { keys: keys as string[], type: "delete-objects" };
  }
  if (record.type === "workflow") {
    const { id, params, quick, terminate, workflow } = record;
    if (
      !(isWorkflowName(workflow) && isWorkflowInstanceId(id) && params) ||
      typeof params !== "object" ||
      Array.isArray(params) ||
      (terminate !== undefined &&
        !(
          Array.isArray(terminate) &&
          terminate.length <= 20 &&
          terminate.every(isWorkflowInstanceId)
        ))
    ) {
      return null;
    }
    return {
      id,
      params: params as Record<string, unknown>,
      ...(quick === true && workflow === "card-processing" ? { quick } : {}),
      ...(terminate ? { terminate: terminate as string[] } : {}),
      type: "workflow",
      workflow,
    };
  }
  return null;
};

const readItems = opInput(
  Schema.Array(Schema.Unknown).check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(MAX_DISPATCH_ITEMS)
  ),
  "invalid_dispatch_items"
);

/** The items a sender asked for; one that isn't valid reads as `null`. */
export const parseDispatchItems = (
  items: unknown
): Effect.Effect<(DispatchItem | null)[], InvalidOpInput> =>
  Effect.map(readItems(items), (valid) => valid.map(parseItem));

const terminateInstances = (binding: Workflow, ids: string[]) =>
  Effect.forEach(
    ids,
    (id) =>
      Effect.gen(function* () {
        const instance = yield* Effect.tryPromise(() => binding.get(id));
        const { status } = yield* Effect.tryPromise(() => instance.status());
        if (!isFinishedState(status)) {
          yield* Effect.tryPromise(() => instance.terminate());
        }
      }).pipe(Effect.ignore),
    { concurrency: 8, discard: true }
  );

export const dispatchItems = (
  env: WorkflowBindingsEnv,
  items: (DispatchItem | null)[],
  origin: WorkflowOriginParams
): Effect.Effect<DispatchResult> =>
  Effect.gen(function* () {
    const results: DispatchItemResult[] = items.map((item, index) => ({
      index,
      ok: false,
      ...(item ? {} : { error: "invalid_item" }),
    }));

    const events = items.flatMap((item, index) => {
      if (item?.type !== "analytics-event") {
        return [];
      }
      results[index] = { index, ok: true };
      return [item];
    });
    // Sent beside the runs, never before them: a card shouldn't wait for
    // PostHog to answer before its processing starts. Whatever happens to the
    // rest, the events are waited for: their outbox rows are already gone.
    const sending = yield* Effect.forkChild(sendBackendEvents(env, events));
    yield* deliver(env, items, origin, results).pipe(
      Effect.ensuring(Fiber.await(sending))
    );
    return { results };
  });

/**
 * Hands a quick run to the Worker, which answers before the run is done. One
 * that can't be handed over starts as a Workflow instead.
 */
const startQuickRun = (
  env: WorkflowBindingsEnv,
  item: Extract<DispatchItem, { type: "workflow" }>,
  origin: WorkflowOriginParams
): Effect.Effect<boolean> => {
  const { CORE } = env;
  if (!(item.quick && CORE)) {
    return Effect.succeed(false);
  }
  return tryCall({
    try: () =>
      CORE.runCard({
        instanceId: item.id,
        params: {
          ...(item.params as unknown as CardProcessingParams),
          ...origin,
        },
      }),
    catch: errorMessage,
  }).pipe(
    Effect.as(true),
    Effect.catch((error) =>
      Effect.logWarning("[dispatch] quick run not started", { error }).pipe(
        Effect.as(false)
      )
    )
  );
};

/** Queues the deletions and starts the runs, noting each item's outcome. */
const deliver = (
  env: WorkflowBindingsEnv,
  items: (DispatchItem | null)[],
  origin: WorkflowOriginParams,
  results: DispatchItemResult[]
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const deletions = items.flatMap((item, index) =>
      item?.type === "delete-objects" ? [{ index, keys: item.keys }] : []
    );
    if (deletions.length > 0) {
      if (env.OBJECT_DELETIONS) {
        const bodies = deletions.map(({ keys }) => ({ keys }));
        const failed = yield* Queues.use((queues) =>
          queues.sendInBatches("OBJECT_DELETIONS", bodies)
        ).pipe(Effect.provide(Queues.layer(env)));
        deletions.forEach(({ index }, position) => {
          const error = failed.get(position);
          results[index] =
            error === undefined
              ? { index, ok: true }
              : { error, index, ok: false };
        });
      } else {
        for (const { index } of deletions) {
          results[index] = { error: "queue_missing", index, ok: false };
        }
      }
    }

    const byWorkflow = new Map<
      WorkflowName,
      {
        index: number;
        item: Extract<DispatchItem, { type: "workflow" }>;
      }[]
    >();
    const quick = yield* Effect.forEach(
      items,
      (item) =>
        item?.type === "workflow"
          ? startQuickRun(env, item, origin)
          : Effect.succeed(false),
      { concurrency: "unbounded" }
    );
    items.forEach((item, index) => {
      if (quick[index]) {
        results[index] = { index, ok: true };
      } else if (item?.type === "workflow") {
        const group = byWorkflow.get(item.workflow) ?? [];
        group.push({ index, item });
        byWorkflow.set(item.workflow, group);
      }
    });
    for (const [name, group] of byWorkflow) {
      const binding = workflowBinding(env, name);
      if (!binding) {
        for (const { index } of group) {
          results[index] = { error: "workflow_missing", index, ok: false };
        }
        continue;
      }
      const replaced = group.flatMap(({ item }) => item.terminate ?? []);
      if (replaced.length > 0) {
        yield* terminateInstances(binding, replaced);
      }
      const batch = yield* Effect.result(
        Effect.tryPromise(() =>
          binding.createBatch({
            instances: group.map(({ item }) => ({
              id: item.id,
              params: { ...item.params, ...origin },
            })),
          })
        )
      );
      if (Result.isSuccess(batch)) {
        const { errors } = batch.success;
        const failed = new Map<number, string>();
        for (const error of errors) {
          if (!DUPLICATE_INSTANCE_CODES.has(error.code)) {
            failed.set(error.index, error.message);
          }
        }
        group.forEach(({ index }, position) => {
          const error = failed.get(position);
          results[index] =
            error === undefined
              ? { index, ok: true }
              : { error, index, ok: false };
        });
      } else {
        const error = batch.failure.cause;
        const message =
          error instanceof Error ? error.message : "create_failed";
        for (const { index } of group) {
          results[index] = { error: message, index, ok: false };
        }
      }
    }
  });
