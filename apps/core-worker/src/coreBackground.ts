import {
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { gatedEnv } from "./deletionGate";
import { errorMessage } from "./errors";
import { InvalidOpInput } from "./opFailure";
import type { FilesOpsEnv } from "./ops";
import {
  type DispatchItem,
  type DispatchResult,
  isVaultName,
  isWorkflowInstanceId,
  isWorkflowName,
  MAX_DISPATCH_ITEMS,
} from "./protocol";
import type { AiBackfillMessage } from "./queues/aiBackfill";
import { Queues, runThrowingCause } from "./services";
import { log } from "./services/logging";
import { listObjects } from "./storage/objectOps";
import {
  dispatchItems,
  parseDispatchItems,
  type WorkflowBindingsEnv,
  workflowBinding,
} from "./workflows/dispatch";
import { type Ending, endingOf } from "./workflows/instanceStatus";

// The Core Worker's background work the backend calls, as plain functions:
// each account's vault hands its due outbox rows here (`dispatchVaultItems`),
// asks how its silent runs ended (`runEndings`), and queues cards for the AI
// backfill. Runs it starts carry `vault`, and reach that vault through
// src/workflows/backend.ts.

/** The bindings these functions use; each is optional, as in tests. */
export interface CoreBackgroundEnv extends WorkflowBindingsEnv {
  AI_BACKFILL?: Queue<AiBackfillMessage>;
  BUCKET?: R2Bucket;
  OBJECT_GATES?: DurableObjectNamespace;
}

const vaultOf = (value: unknown): string => {
  if (!isVaultName(value)) {
    throw new InvalidOpInput("invalid_vault");
  }
  return value;
};

/** How a run a vault sent ended, or that it still runs. */
export type RunEnding = Ending & { instanceId: string };

/** Starts a vault's runs, queues its deletions and sends its events. */
export const dispatchVaultItems = (
  env: CoreBackgroundEnv,
  vault: string,
  items: DispatchItem[]
): Promise<DispatchResult> =>
  dispatchItems(env, parseDispatchItems({ items }), { vault: vaultOf(vault) });

/**
 * Sends backend analytics events the crons record outside any vault
 * (WorkOS's failed sign-ins), as a vault's are sent.
 */
export const sendCronEvents = (
  env: CoreBackgroundEnv,
  items: DispatchItem[]
): Promise<DispatchResult> =>
  dispatchItems(
    env,
    parseDispatchItems({ items }).map((item) =>
      item?.type === "analytics-event" ? item : null
    ),
    // Events start no runs, so no vault takes this origin.
    { vault: "crons" }
  );

/**
 * One page of the objects under the vault's own R2 prefix, for its orphan
 * report: `list-objects`, limited here to the account's own keys.
 */
export const listVaultObjects = async (
  env: CoreBackgroundEnv,
  vault: string,
  keyPrefix: string,
  cursor: string | null
): Promise<{
  cursor: string | null;
  objects: { key: string; lastModified: number; size: number }[];
}> => {
  const { BUCKET } = env;
  if (!BUCKET) {
    throw new Error("bucket_missing");
  }
  const prefix = filesCardKeyPrefix(
    parseFilesKeyPrefix(keyPrefix),
    vaultOf(vault)
  ).replace(/cards$/u, "");
  return await listObjects(gatedEnv({ ...env, BUCKET }) as FilesOpsEnv, {
    limit: 1000,
    prefix,
    ...(cursor ? { cursor } : {}),
  });
};

/** How each run ended, for the vault's reconcile of its silent runs. */
export const runEndings = async (
  env: CoreBackgroundEnv,
  runs: { instanceId: string; workflow: string }[]
): Promise<RunEnding[]> => {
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
    try {
      endings.push({ instanceId, ...(await endingOf(binding, instanceId)) });
    } catch (error) {
      log.error("[core-worker] instance lookup failed", {
        error: errorMessage(error),
        instanceId,
      });
      endings.push({ instanceId, status: "running" });
    }
  }
  return endings;
};

/**
 * Queues cards the vault claimed for the AI backfill
 * (`claimAiBackfillCards`); the queue's consumer runs each one against the
 * vault.
 */
export const queueAiBackfill = async (
  env: CoreBackgroundEnv,
  vault: string,
  cards: { cardId: string; rev: number }[]
): Promise<void> => {
  const queue = env.AI_BACKFILL;
  if (!queue) {
    throw new Error("ai_backfill_queue_missing");
  }
  const name = vaultOf(vault);
  if (!Array.isArray(cards) || cards.length > MAX_DISPATCH_ITEMS) {
    throw new InvalidOpInput("invalid_cards");
  }
  if (cards.length === 0) {
    return;
  }
  await runThrowingCause(
    Queues.layer(env),
    Queues.use((queues) =>
      queues.sendBatch(
        "AI_BACKFILL",
        cards.map(
          ({ cardId, rev }): MessageSendRequest<AiBackfillMessage> => ({
            body: { cardId, rev, vault: name },
          })
        )
      )
    )
  );
};
