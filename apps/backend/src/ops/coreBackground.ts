import {
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { Effect, Schema } from "effect";
import { gatedEnv, type ObjectGates } from "../deletionGate/deletionGate";
import { errorMessage } from "../errors";
import {
  InvalidOpInput,
  type OpFailure,
  OpInternal,
  opError,
} from "./opFailure";
import { opInput } from "./opParams";
import type { FilesOpsEnv } from "./ops";
import {
  type DispatchItem,
  type DispatchResult,
  isVaultName,
  isWorkflowInstanceId,
  isWorkflowName,
  MAX_DISPATCH_ITEMS,
} from "../protocol";
import { listObjects, type R2WriteFailed } from "../storage/objectOps";
import {
  dispatchItems,
  parseDispatchItems,
  type WorkflowBindingsEnv,
  workflowBinding,
} from "../workflows/dispatch";
import { type Ending, instanceEnding } from "../workflows/instanceStatus";

export interface CoreBackgroundEnv extends WorkflowBindingsEnv {
  BUCKET?: R2Bucket;
  OBJECT_GATES?: ObjectGates;
}

const vaultOf = opInput(
  Schema.String.check(Schema.makeFilter((value: string) => isVaultName(value))),
  "invalid_vault"
);

export type RunEnding = Ending & { instanceId: string };

export const dispatchVaultItems = Effect.fnUntraced(function* (
  env: CoreBackgroundEnv,
  vault: string,
  items: DispatchItem[]
): Effect.fn.Return<DispatchResult, InvalidOpInput> {
  const parsed = yield* parseDispatchItems(items);
  return yield* dispatchItems(env, parsed, { vault: yield* vaultOf(vault) });
});

export const sendCronEvents = (
  env: CoreBackgroundEnv,
  items: DispatchItem[]
): Effect.Effect<DispatchResult, InvalidOpInput> =>
  Effect.flatMap(parseDispatchItems(items), (parsed) =>
    dispatchItems(
      env,
      parsed.map((item) => (item?.type === "analytics-event" ? item : null)),
      { vault: "crons" }
    )
  );

export interface VaultObjectsPage {
  cursor: string | null;
  objects: { key: string; lastModified: number; size: number }[];
}

/**
 * One page of the objects under the vault's own R2 prefix, for its orphan
 * report: `list-objects`, limited here to the account's own keys.
 */
export const listVaultObjects = Effect.fnUntraced(function* (
  env: CoreBackgroundEnv,
  vault: string,
  keyPrefix: string,
  cursor: string | null
): Effect.fn.Return<VaultObjectsPage, OpFailure | OpInternal | R2WriteFailed> {
  const { BUCKET } = env;
  if (!BUCKET) {
    return yield* new OpInternal({ cause: new Error("bucket_missing") });
  }
  const account = yield* vaultOf(vault);
  const root = yield* Effect.try({
    try: () => filesCardKeyPrefix(parseFilesKeyPrefix(keyPrefix), account),
    catch: opError,
  });
  return yield* listObjects(gatedEnv({ ...env, BUCKET }) as FilesOpsEnv, {
    limit: 1000,
    prefix: root.replace(/cards$/u, ""),
    ...(cursor ? { cursor } : {}),
  });
});

export const runEndings = Effect.fnUntraced(function* (
  env: CoreBackgroundEnv,
  runs: { instanceId: string; workflow: string }[]
): Effect.fn.Return<RunEnding[], InvalidOpInput> {
  if (!Array.isArray(runs) || runs.length > MAX_DISPATCH_ITEMS) {
    return yield* new InvalidOpInput("invalid_runs");
  }
  const endings: RunEnding[] = [];
  for (const { instanceId, workflow } of runs) {
    const binding = isWorkflowName(workflow)
      ? workflowBinding(env, workflow)
      : undefined;
    if (!(binding && isWorkflowInstanceId(instanceId))) {
      continue;
    }
    endings.push(
      yield* instanceEnding(binding, instanceId).pipe(
        Effect.map((ending): RunEnding => ({ instanceId, ...ending })),
        Effect.catch(({ cause }) =>
          Effect.logError("[backend] instance lookup failed", {
            error: errorMessage(cause),
            instanceId,
          }).pipe(Effect.as<RunEnding>({ instanceId, status: "running" }))
        )
      )
    );
  }
  return endings;
});
