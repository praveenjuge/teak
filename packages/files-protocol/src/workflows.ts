export type WorkflowRpcKind = "action" | "mutation" | "query";

/**
 * A card-processing write only lands while the card is still on the
 * processing revision the workflow started for. Editing a card bumps the
 * revision, so a run it replaced can never overwrite newer output.
 */
export interface WorkflowRpcGuard {
  cardId: string;
  rev: number;
}

export interface WorkflowRpcRequest {
  /** Wire JSON (`toWireJson` in @teak/shared/wireValue) of the arguments. */
  args: unknown;
  guard?: WorkflowRpcGuard;
  kind: WorkflowRpcKind;
  /** `path/to/module:export`, a name in `@teak/shared/appApi`. */
  name: string;
}

/**
 * Why teak-api refused a guarded write: the card is gone, or a newer run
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

export type WorkflowRpcResponse =
  | { ok: true; value: unknown }
  | {
      /**
       * An `AppError`'s code: a `WorkflowRpcErrorCode` or the function's
       * own. In a batch, `index` names the op that failed.
       */
      error: { code?: string; data?: unknown; index?: number; message: string };
      ok: false;
    };

const RPC_KINDS = new Set<string>(["action", "mutation", "query"]);
const FUNCTION_NAME = /^[A-Za-z0-9_/.-]{1,200}:[A-Za-z0-9_]{1,100}$/u;

export const parseWorkflowRpcRequest = (
  value: unknown
): WorkflowRpcRequest | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const { args, guard, kind, name } = value as Record<string, unknown>;
  if (
    typeof kind !== "string" ||
    !RPC_KINDS.has(kind) ||
    typeof name !== "string" ||
    !FUNCTION_NAME.test(name) ||
    args === undefined
  ) {
    return null;
  }
  if (guard !== undefined) {
    if (!guard || typeof guard !== "object" || Array.isArray(guard)) {
      return null;
    }
    const { cardId, rev } = guard as Record<string, unknown>;
    if (
      kind !== "mutation" ||
      typeof cardId !== "string" ||
      !cardId ||
      typeof rev !== "number" ||
      !Number.isSafeInteger(rev) ||
      rev < 0
    ) {
      return null;
    }
    return {
      args,
      guard: { cardId, rev },
      kind: kind as WorkflowRpcKind,
      name,
    };
  }
  return { args, kind: kind as WorkflowRpcKind, name };
};

/** One query or mutation in a batch. */
export interface WorkflowRpcBatchOp {
  /** Wire JSON (`toWireJson` in @teak/shared/wireValue) of the arguments. */
  args: unknown;
  kind: "mutation" | "query";
  /** `path/to/module:export`, a name in `@teak/shared/appApi`. */
  name: string;
}

/**
 * Several queries and mutations in one call: teak-api runs them in
 * order in one transaction (a mutation when any op writes or a guard is
 * given, else a query), checking the guard once before the first. One that
 * fails rolls the earlier writes back and refuses the whole batch, naming its
 * index. The value is an array with each op's result.
 */
export interface WorkflowRpcBatchRequest {
  guard?: WorkflowRpcGuard;
  kind: "batch";
  ops: WorkflowRpcBatchOp[];
}

export const WORKFLOW_RPC_MAX_BATCH_OPS = 16;

const parseGuard = (guard: unknown): WorkflowRpcGuard | null => {
  if (!guard || typeof guard !== "object" || Array.isArray(guard)) {
    return null;
  }
  const { cardId, rev } = guard as Record<string, unknown>;
  return typeof cardId === "string" &&
    cardId &&
    typeof rev === "number" &&
    Number.isSafeInteger(rev) &&
    rev >= 0
    ? { cardId, rev }
    : null;
};

export const parseWorkflowRpcBatchRequest = (
  value: unknown
): WorkflowRpcBatchRequest | null => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const { guard, kind, ops } = value as Record<string, unknown>;
  if (
    kind !== "batch" ||
    !Array.isArray(ops) ||
    ops.length === 0 ||
    ops.length > WORKFLOW_RPC_MAX_BATCH_OPS
  ) {
    return null;
  }
  const parsedOps: WorkflowRpcBatchOp[] = [];
  for (const op of ops) {
    if (!op || typeof op !== "object" || Array.isArray(op)) {
      return null;
    }
    const { args, kind: opKind, name } = op as Record<string, unknown>;
    if (
      (opKind !== "query" && opKind !== "mutation") ||
      typeof name !== "string" ||
      !FUNCTION_NAME.test(name) ||
      args === undefined
    ) {
      return null;
    }
    parsedOps.push({ args, kind: opKind, name });
  }
  if (guard === undefined) {
    return { kind: "batch", ops: parsedOps };
  }
  const parsedGuard = parseGuard(guard);
  return parsedGuard
    ? { guard: parsedGuard, kind: "batch", ops: parsedOps }
    : null;
};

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
 * through teak-api's `WorkflowGateway` over a service binding.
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
