import {
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { Effect, Result } from "effect";
import { gatedEnv } from "./deletionGate";
import { errorMessage } from "./errors";
import { InvalidOpInput, runOpEffect } from "./opFailure";
import type { FilesOpsEnv } from "./ops";
import {
  type DispatchItem,
  type DispatchResult,
  isVaultName,
  isWorkflowInstanceId,
  isWorkflowName,
  MAX_DISPATCH_ITEMS,
} from "./protocol";
import { log } from "./services/logging";
import { listObjects } from "./storage/objectOps";
import {
  dispatchItems,
  parseDispatchItems,
  type WorkflowBindingsEnv,
  workflowBinding,
} from "./workflows/dispatch";
import { type Ending, instanceEnding } from "./workflows/instanceStatus";

export interface CoreBackgroundEnv extends WorkflowBindingsEnv {
  BUCKET?: R2Bucket;
  OBJECT_GATES?: DurableObjectNamespace;
}

const vaultOf = (value: unknown): string => {
  if (!isVaultName(value)) {
    throw new InvalidOpInput("invalid_vault");
  }
  return value;
};

export type RunEnding = Ending & { instanceId: string };

export const dispatchVaultItems = (
  env: CoreBackgroundEnv,
  vault: string,
  items: DispatchItem[]
): Promise<DispatchResult> =>
  dispatchItems(env, parseDispatchItems({ items }), { vault: vaultOf(vault) });

export const sendCronEvents = (
  env: CoreBackgroundEnv,
  items: DispatchItem[]
): Promise<DispatchResult> =>
  dispatchItems(
    env,
    parseDispatchItems({ items }).map((item) =>
      item?.type === "analytics-event" ? item : null
    ),
    { vault: "crons" }
  );

/**
 * One page of the objects under the vault's own R2 prefix, for its orphan
 * report: `list-objects`, limited here to the account's own keys.
 */
export const listVaultObjects = (
  env: CoreBackgroundEnv,
  vault: string,
  keyPrefix: string,
  cursor: string | null
): Promise<{
  cursor: string | null;
  objects: { key: string; lastModified: number; size: number }[];
}> =>
  runOpEffect(
    Effect.suspend(() => {
      const { BUCKET } = env;
      if (!BUCKET) {
        throw new Error("bucket_missing");
      }
      const prefix = filesCardKeyPrefix(
        parseFilesKeyPrefix(keyPrefix),
        vaultOf(vault)
      ).replace(/cards$/u, "");
      return listObjects(gatedEnv({ ...env, BUCKET }) as FilesOpsEnv, {
        limit: 1000,
        prefix,
        ...(cursor ? { cursor } : {}),
      });
    })
  );

export const runEndings = (
  env: CoreBackgroundEnv,
  runs: { instanceId: string; workflow: string }[]
): Promise<RunEnding[]> =>
  Effect.runPromise(
    Effect.gen(function* () {
      if (!Array.isArray(runs) || runs.length > MAX_DISPATCH_ITEMS) {
        throw new InvalidOpInput("invalid_runs");
      }
      const endings: RunEnding[] = [];
      for (const { instanceId, workflow } of runs) {
        const binding = isWorkflowName(workflow)
          ? workflowBinding(env, workflow)
          : undefined;
        if (!(binding && isWorkflowInstanceId(instanceId))) {
          continue;
        }
        const ending = yield* Effect.result(
          instanceEnding(binding, instanceId)
        );
        if (Result.isSuccess(ending)) {
          endings.push({ instanceId, ...ending.success });
        } else {
          const error = ending.failure.cause;
          log.error("[core-worker] instance lookup failed", {
            error: errorMessage(error),
            instanceId,
          });
          endings.push({ instanceId, status: "running" });
        }
      }
      return endings;
    })
  );
