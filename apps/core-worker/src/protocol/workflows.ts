/**
 * A card-processing write only lands while the card is still on the
 * processing revision the workflow started for. Editing a card bumps the
 * revision, so a run it replaced can never overwrite newer output.
 */
export interface WorkflowRpcGuard {
  cardId: string;
  rev: number;
}

/**
 * Why the vault refused a guarded write: the card is gone, or a newer run
 * replaced this one. Another try can't land either.
 */
export const WORKFLOW_RPC_ERROR_CODES = [
  "card_missing",
  "stale_processing_revision",
] as const;
export type WorkflowRpcErrorCode = (typeof WORKFLOW_RPC_ERROR_CODES)[number];

export const isWorkflowRpcErrorCode = (
  value: unknown
): value is WorkflowRpcErrorCode =>
  typeof value === "string" &&
  (WORKFLOW_RPC_ERROR_CODES as readonly string[]).includes(value);

export const WORKFLOW_NAMES = ["card-processing", "export", "import"] as const;
export type WorkflowName = (typeof WORKFLOW_NAMES)[number];

/** The Worker binding each workflow runs under, in every Wrangler config. */
export const WORKFLOW_BINDINGS = {
  "card-processing": "CARD_PROCESSING",
  export: "EXPORTS",
  import: "IMPORTS",
} as const satisfies Record<WorkflowName, string>;
export type WorkflowBindingName =
  (typeof WORKFLOW_BINDINGS)[keyof typeof WORKFLOW_BINDINGS];

export const isWorkflowName = (value: unknown): value is WorkflowName =>
  typeof value === "string" &&
  (WORKFLOW_NAMES as readonly string[]).includes(value);

const INSTANCE_ID = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/u;

export const isWorkflowInstanceId = (value: unknown): value is string =>
  typeof value === "string" && INSTANCE_ID.test(value);

export const cardProcessingInstanceId = (cardId: string, rev: number) =>
  `card-${cardId}-${rev}`;
export const exportInstanceId = (jobId: string) => `export-${jobId}`;
export const importInstanceId = (jobId: string) => `import-${jobId}`;
export interface ExportParams {
  jobId: string;
  userId: string;
}

export interface ImportParams {
  jobId: string;
}

export const MAX_DISPATCH_ITEMS = 100;
export const MAX_DISPATCH_DELETE_KEYS = 100;

/**
 * A backend product event the Worker sends to PostHog (`$lib:
 * teak-backend`). Field names on the wire don't start with `$`, so the
 * Worker adds `$app_version` and `$set` itself.
 */
export interface AnalyticsEventItem {
  appVersion?: string;
  distinctId?: string;
  event: string;
  properties: Record<string, unknown>;
  set?: Record<string, unknown>;
  /** ISO time of the change that recorded the event. */
  timestamp: string;
  type: "analytics-event";
  /** PostHog drops a repeat of an event with the same UUID. */
  uuid: string;
}

export type DispatchItem =
  | {
      id: string;
      params: Record<string, unknown>;
      /** Short enough to run at once, without a Workflow (`CoreOps.runCard`). */
      quick?: true;
      terminate?: string[];
      type: "workflow";
      workflow: WorkflowName;
    }
  | { keys: string[]; type: "delete-objects" }
  | AnalyticsEventItem;

export const DISPATCH_ITEM_TYPES = [
  "workflow",
  "delete-objects",
  "analytics-event",
] as const satisfies readonly DispatchItem["type"][];

/**
 * Where a run reads and writes: the account's vault (its Teak user ID),
 * through the vault's Durable Object RPC (`UserVault.cardProcessing`, `imports`, `exports`).
 */
export interface WorkflowOriginParams {
  vault: string;
}

const VAULT_NAME = /^[A-Za-z0-9_-]{1,200}$/u;

/** A Teak user ID that can name a vault. */
export const isVaultName = (value: unknown): value is string =>
  typeof value === "string" && VAULT_NAME.test(value);

export interface DispatchItemResult {
  error?: string;
  index: number;
  ok: boolean;
}

export interface DispatchResult {
  results: DispatchItemResult[];
}

/** How a run reports its end to `workflowDispatch.complete`. */
export type WorkflowCompletionStatus = "complete" | "errored";
