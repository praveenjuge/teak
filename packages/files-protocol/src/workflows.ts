export const WORKFLOW_RPC_PATH = "/__workflow/v1" as const;

export const WORKFLOW_RPC_MAX_TTL_SECONDS = 5 * 60;

export const WORKFLOW_RPC_MAX_BODY_BYTES = 4 * 1024 * 1024;

export const buildWorkflowRpcSecretPayload = (convexSiteUrl: string): string =>
  ["workflow-rpc-secret", "1", convexSiteUrl].join("\n");

export const buildWorkflowRpcSigningPayload = ({
  bodySha256,
  convexSiteUrl,
  expiresAt,
  requestId,
}: {
  bodySha256: string;
  convexSiteUrl: string;
  expiresAt: string;
  requestId: string;
}): string =>
  ["workflow-rpc", "2", convexSiteUrl, requestId, expiresAt, bodySha256].join(
    "\n"
  );

/** Signed with the deployment's workflow RPC secret over `JSON.stringify(items)`. */
export const buildWorkflowDispatchSigningPayload = ({
  convexSiteUrl,
  expiresAt,
  itemsSha256,
}: {
  convexSiteUrl: string;
  expiresAt: string;
  itemsSha256: string;
}): string =>
  ["workflow-dispatch", "1", convexSiteUrl, expiresAt, itemsSha256].join("\n");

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
  /** Convex JSON (`convexToJson`) of the function's arguments. */
  args: unknown;
  guard?: WorkflowRpcGuard;
  kind: WorkflowRpcKind;
  /** `path/to/module:export`, as `getFunctionName` gives it. */
  name: string;
}

/**
 * Why Convex refused a guarded write: the card is gone, or a newer run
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
       * A `ConvexError`'s code: a `WorkflowRpcErrorCode` or the function's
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
  /** Convex JSON (`convexToJson`) of the function's arguments. */
  args: unknown;
  kind: "mutation" | "query";
  /** `path/to/module:export`, as `getFunctionName` gives it. */
  name: string;
}

/**
 * Several queries and mutations in one signed call: Convex runs them in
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

export const WORKFLOW_NAMES = [
  "card-processing",
  "export",
  "import",
  "account-deletion",
  "maintenance",
] as const;
export type WorkflowName = (typeof WORKFLOW_NAMES)[number];

/** The Worker binding each workflow runs under, in every Wrangler config. */
export const WORKFLOW_BINDINGS = {
  "account-deletion": "ACCOUNT_DELETION",
  "card-processing": "CARD_PROCESSING",
  export: "EXPORTS",
  import: "IMPORTS",
  maintenance: "MAINTENANCE",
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
export const accountDeletionInstanceId = (
  stateId: string,
  generation: number,
  attempt: number
) => `account-deletion-${stateId}-${generation}-${attempt}`;

export interface ExportParams {
  jobId: string;
  userId: string;
}

export interface ImportParams {
  jobId: string;
}

export interface AccountDeletionParams {
  generation: number;
  stateId: string;
}

export const MAINTENANCE_TASKS = [
  "card-cleanup",
  "export-cleanup",
  "orphan-sweep",
  "receipt-cleanup",
] as const;
export type MaintenanceTask = (typeof MAINTENANCE_TASKS)[number];

export interface MaintenanceParams {
  task: MaintenanceTask;
}

export const MAX_DISPATCH_ITEMS = 100;
export const MAX_DISPATCH_DELETE_KEYS = 100;

/**
 * A backend product event the Worker sends to PostHog as Convex would have
 * (`$lib: teak-backend`). Convex field names can't start with `$`, so the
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

export interface DispatchParams {
  convexSiteUrl: string;
  /** Unix seconds; the proof is refused after this. */
  expiresAt: string;
  items: DispatchItem[];
  signature: string;
}

/**
 * Where a run reads and writes: a Convex deployment's HTTP origin, through
 * its signed workflow gateway, or, for an account on teak-api, the account's
 * vault (its Teak user ID), through teak-api's `WorkflowGateway` over a
 * service binding. Exactly one is set.
 */
export type WorkflowOriginParams =
  | { convexSiteUrl: string; vault?: undefined }
  | { convexSiteUrl?: undefined; vault: string };

const VAULT_NAME = /^[A-Za-z0-9_-]{1,200}$/u;

/** A Teak user ID that can name a vault. */
export const isVaultName = (value: unknown): value is string =>
  typeof value === "string" && VAULT_NAME.test(value);

/**
 * Names a run's backend in logs and AI usage: the Convex origin, or
 * `teak-api` for a vault.
 */
export const workflowOriginLabel = (origin: WorkflowOriginParams): string =>
  origin.convexSiteUrl ?? "teak-api";

export const normalizeConvexSiteUrl = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length > 300) {
    return null;
  }
  try {
    const url = new URL(value);
    if (
      !(url.protocol === "https:" || url.protocol === "http:") ||
      url.username ||
      url.password ||
      (url.pathname !== "/" && url.pathname !== "") ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
};

export const parseConvexSiteUrls = (value: string | undefined): string[] => [
  ...new Set(
    (value ?? "")
      .split(",")
      .map((entry) => normalizeConvexSiteUrl(entry.trim()))
      .filter((entry): entry is string => entry !== null)
  ),
];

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
