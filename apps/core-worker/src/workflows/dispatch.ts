import { isValidObjectKey } from "@teak/shared/files/storage";
import { Effect, Result } from "effect";
import { InvalidOpInput } from "../opFailure";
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
import { sendBackendEvents, type TelemetryEnvVars } from "../telemetry";
import { isFinishedState } from "./instanceStatus";

export interface ObjectDeletionMessage {
  keys: string[];
}

export interface WorkflowBindingsEnv
  extends TelemetryEnvVars,
    Partial<Record<WorkflowBindingName, Workflow>> {
  OBJECT_DELETIONS?: Queue<ObjectDeletionMessage>;
}

export const workflowBinding = (
  env: WorkflowBindingsEnv,
  name: WorkflowName
): Workflow | undefined => env[WORKFLOW_BINDINGS[name]];

/** createBatch reports an ID that already exists, or repeats, with these. */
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
    const { id, params, terminate, workflow } = record;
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
      ...(terminate ? { terminate: terminate as string[] } : {}),
      type: "workflow",
      workflow,
    };
  }
  return null;
};

export const parseDispatchItems = (params: Record<string, unknown>) => {
  const { items } = params;
  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > MAX_DISPATCH_ITEMS
  ) {
    throw new InvalidOpInput("invalid_dispatch_items");
  }
  return items.map(parseItem);
};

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

/**
 * Starts the runs, queues the deletions and sends the events a vault
 * handed over; each run's params gain the vault it calls back.
 */
export const dispatchItems = (
  env: WorkflowBindingsEnv,
  items: (DispatchItem | null)[],
  origin: WorkflowOriginParams,
  ctx?: Pick<ExecutionContext, "waitUntil">
): Promise<DispatchResult> =>
  Effect.runPromise(
    Effect.gen(function* () {
      const results: DispatchItemResult[] = items.map((item, index) => ({
        index,
        ok: false,
        ...(item ? {} : { error: "invalid_item" }),
      }));

      // Each event counts as delivered once handed over; the send is best
      // effort and runs after the response.
      const events = items.flatMap((item, index) => {
        if (item?.type !== "analytics-event") {
          return [];
        }
        results[index] = { index, ok: true };
        return [item];
      });
      if (events.length > 0) {
        const sent = sendBackendEvents(env, events);
        if (ctx) {
          ctx.waitUntil(sent);
        } else {
          yield* Effect.promise(() => sent);
        }
      }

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
        Array<{
          index: number;
          item: Extract<DispatchItem, { type: "workflow" }>;
        }>
      >();
      items.forEach((item, index) => {
        if (item?.type === "workflow") {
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
      return { results };
    })
  );
