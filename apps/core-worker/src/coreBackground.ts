import {
  type DispatchResult,
  filesCardKeyPrefix,
  isVaultName,
  isWorkflowInstanceId,
  isWorkflowName,
  MAX_DISPATCH_ITEMS,
  parseFilesKeyPrefix,
} from "@teak/files-protocol";
import { gatedEnv } from "./deletionGate";
import { errorMessage } from "./errors";
import type { CoreEnv as Env } from "./index";
import { InvalidOpInput } from "./opFailure";
import type { AiBackfillMessage } from "./queues/aiBackfill";
import { listObjects } from "./storage/objectOps";
import {
  dispatchItems,
  parseDispatchItems,
  workflowBinding,
} from "./workflows/dispatch";
import { type Ending, endingOf } from "./workflows/instanceStatus";

// The backend's way into the Core Worker's background work, as plain calls:
// each account's vault hands its due outbox rows here (`dispatch`), asks how
// its silent runs ended (`endings`), and queues cards for the AI backfill.
// Runs it starts carry `vault`, and reach that vault through
// src/workflows/backend.ts.

const vaultOf = (value: unknown): string => {
  if (!isVaultName(value)) {
    throw new InvalidOpInput("invalid_vault");
  }
  return value;
};

/** How a run a vault sent ended, or that it still runs. */
export type RunEnding = Ending & { instanceId: string };

/**
 * The background functions for one invocation. Without `ctx` (in a vault),
 * each call waits for its sends.
 */
export const createCoreBackground = (
  env: Env,
  ctx?: Pick<ExecutionContext, "waitUntil">
) => ({
  /** Starts the runs, queues the deletions and sends the events. */
  async dispatch(vault: string, items: unknown[]): Promise<DispatchResult> {
    return await dispatchItems(
      gatedEnv(env),
      parseDispatchItems({ items }),
      { vault: vaultOf(vault) },
      ctx
    );
  },

  /**
   * Sends backend analytics events the backend's crons record outside any
   * vault (WorkOS's failed sign-ins), as `dispatch` sends a vault's.
   */
  async events(items: unknown[]): Promise<DispatchResult> {
    const parsed = parseDispatchItems({ items }).map((item) =>
      item?.type === "analytics-event" ? item : null
    );
    return await dispatchItems(
      gatedEnv(env),
      parsed,
      { vault: "teak-api" },
      ctx
    );
  },

  /**
   * One page of the objects under the vault's own R2 prefix, for its
   * orphan report: `list-objects`, which no backend may call over the
   * network, limited here to the account's own keys.
   */
  async listVaultObjects(
    vault: string,
    keyPrefix: string,
    cursor: string | null
  ): Promise<{
    cursor: string | null;
    objects: { key: string; lastModified: number; size: number }[];
  }> {
    const prefix = filesCardKeyPrefix(
      parseFilesKeyPrefix(keyPrefix),
      vaultOf(vault)
    ).replace(/cards$/u, "");
    return await listObjects(gatedEnv(env), {
      limit: 1000,
      prefix,
      ...(cursor ? { cursor } : {}),
    });
  },

  /** How each run ended, for the vault's reconcile of its silent runs. */
  async endings(
    runs: { instanceId: string; workflow: string }[]
  ): Promise<RunEnding[]> {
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
        console.error("[core-worker] instance lookup failed", {
          error: errorMessage(error),
          instanceId,
        });
        endings.push({ instanceId, status: "running" });
      }
    }
    return endings;
  },

  /**
   * Queues cards the vault claimed for the AI backfill
   * (`claimAiBackfillCards`); the queue's consumer runs each one against
   * the vault.
   */
  async aiBackfill(
    vault: string,
    cards: { cardId: string; rev: number }[]
  ): Promise<void> {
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
    await queue.sendBatch(
      cards.map(
        ({ cardId, rev }): MessageSendRequest<AiBackfillMessage> => ({
          body: { cardId, rev, vault: name },
        })
      )
    );
  },
});
