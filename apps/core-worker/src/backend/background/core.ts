import {
  type DispatchItem,
  type DispatchResult,
  type FilesAiUsageAttribution,
  type FilesErrorCode,
  type FilesNetworkOp,
  type FilesNetworkOpParams,
  type FilesNetworkOpResult,
  type FilesOpOutcome,
  filesExportKeyRoot,
  filesOpOutcome,
  filesOpTimeoutMs,
  filesUserKeyRoot,
  nowInSeconds,
  parseFilesKeyPrefix,
  type SignedUploadUrl,
  signMultipartPartUrl,
  signUploadUrl,
} from "@teak/files-protocol";
import { createCoreBackground } from "../../coreBackground";
import { type DeletionGateEnv, gatedEnv } from "../../deletionGate";
import type { CoreEnv as WorkerEnv } from "../../index";
import type { ReadEnv } from "../reads/context";

// The backend's two ways into the Core Worker's half of this Worker. Ops
// (R2, Workers AI, Vectorize, Containers) go to its `CoreOps` entrypoint over
// the `CORE` self-binding, a fresh invocation, so heavy work never runs on a
// vault's thread. Starting Workflows, looking up how runs ended and queueing
// the AI backfill are plain calls (src/coreBackground.ts).

/** How a run a vault sent ended (the Core Worker's `RunEnding`). */
export type RunEnding = { instanceId: string } & (
  | { error: string; status: "errored" }
  | { status: "complete" }
  | { status: "running" }
);

/** The Core Worker's background functions (src/coreBackground.ts). */
export interface CoreBackground {
  aiBackfill: (
    vault: string,
    cards: { cardId: string; rev: number }[]
  ) => Promise<void>;
  dispatch: (vault: string, items: DispatchItem[]) => Promise<DispatchResult>;
  endings: (
    runs: { instanceId: string; workflow: string }[]
  ) => Promise<RunEnding[]>;
  /** Backend analytics events recorded outside any vault. */
  events: (items: DispatchItem[]) => Promise<DispatchResult>;
  /** One page of the objects under the vault's own R2 prefix. */
  listVaultObjects: (
    vault: string,
    keyPrefix: string,
    cursor: string | null
  ) => Promise<{
    cursor: string | null;
    objects: { key: string; lastModified: number; size: number }[];
  }>;
}

/**
 * The `CoreOps` entrypoint (src/index.ts) over the `CORE` self-binding: one
 * op's result, or a thrown `FilesOpError`.
 */
export interface CoreOps {
  run: <Op extends FilesNetworkOp>(
    op: Op,
    params: FilesNetworkOpParams<Op> & FilesAiUsageAttribution
  ) => Promise<FilesNetworkOpResult<Op>>;
}

export interface CoreEnv
  extends Pick<
      ReadEnv,
      "CORE" | "FILES_BASE" | "FILES_SIGNING_SECRET" | "R2_KEY_PREFIX"
    >,
    Partial<DeletionGateEnv> {
  /** Tests only: a stand-in for the Core Worker's background functions. */
  CORE_BACKGROUND?: CoreBackground;
}

/** `assertR2KeyInNamespace`: Teak only signs and deletes keys it built. */
export const assertKeyInNamespace = (
  env: Pick<ReadEnv, "R2_KEY_PREFIX">,
  key: string
): void => {
  const prefix = parseFilesKeyPrefix(env.R2_KEY_PREFIX);
  if (
    !(
      key.startsWith(filesUserKeyRoot(prefix)) ||
      key.startsWith(filesExportKeyRoot(prefix))
    )
  ) {
    throw new Error("invalid_storage_key_namespace");
  }
};

/** `isCoreWorkerConfigured`: ops can be sent and file links signed. */
export const isCoreConfigured = (env: CoreEnv): boolean =>
  Boolean(env.CORE && env.FILES_BASE && env.FILES_SIGNING_SECRET);

const coreWorker = (env: CoreEnv) => {
  const { CORE, FILES_BASE, FILES_SIGNING_SECRET } = env;
  if (!(CORE && FILES_BASE && FILES_SIGNING_SECRET)) {
    throw new Error("files_worker_not_configured");
  }
  return { base: FILES_BASE, core: CORE, secret: FILES_SIGNING_SECRET };
};

/**
 * `callCoreWorkerOp`: one op, its params and result typed by its entry in
 * `FILES_NETWORK_OP_SPECS`. A timeout, a lost call and every failure that
 * isn't a decline throw, so the caller's retries apply.
 */
export const callCoreOp = <Op extends FilesNetworkOp>(
  env: CoreEnv,
  spec: {
    declineCodes?: readonly FilesErrorCode[];
    op: Op;
    params: FilesNetworkOpParams<Op> & FilesAiUsageAttribution;
    timeoutMs?: number;
  }
): Promise<FilesOpOutcome<FilesNetworkOpResult<Op>>> => {
  const { core } = coreWorker(env);
  const timeoutMs = spec.timeoutMs ?? filesOpTimeoutMs(spec.op);
  return filesOpOutcome(async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        core.run(spec.op, { ...spec.params }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`core_op_timeout:${spec.op}`)),
            timeoutMs
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }, spec.declineCodes);
};

/** `signedUploadUrl`: a URL a client PUTs one object to. */
export const signedUploadUrl = async (
  env: CoreEnv,
  args: {
    contentType: string | null;
    key: string;
    size?: number | null;
    ttlSeconds?: number;
  },
  nowSeconds = nowInSeconds()
): Promise<SignedUploadUrl> => {
  const { base, secret } = coreWorker(env);
  assertKeyInNamespace(env, args.key);
  return await signUploadUrl({ base, secret, ...args }, nowSeconds);
};

/** `signedMultipartPartUrl`: a URL a client PUTs one part to. */
export const signedMultipartPartUrl = async (
  env: CoreEnv,
  args: {
    key: string;
    partNumber: number;
    size?: number | null;
    ttlSeconds?: number;
    uploadId: string;
  },
  nowSeconds = nowInSeconds()
): Promise<string> => {
  const { base, secret } = coreWorker(env);
  assertKeyInNamespace(env, args.key);
  return await signMultipartPartUrl({ base, secret, ...args }, nowSeconds);
};

/**
 * Stores bytes the backend holds (an onboarding file, an email attachment)
 * straight in the bucket, through the deletion gate.
 */
export const putObject = async (
  env: CoreEnv,
  {
    body,
    contentType,
    key,
  }: {
    body: Blob | ArrayBuffer | Uint8Array;
    contentType: string;
    key: string;
  }
): Promise<{ etag: string; key: string; size: number }> => {
  assertKeyInNamespace(env, key);
  if (!env.BUCKET) {
    throw new Error("files_worker_not_configured");
  }
  const { BUCKET } = gatedEnv(env as DeletionGateEnv);
  const stored = await BUCKET.put(key, body, {
    httpMetadata: contentType ? { contentType } : undefined,
  });
  return { etag: stored.httpEtag, key, size: stored.size };
};

/**
 * The Core Worker's background functions, run in this invocation. Every env
 * the backend holds is the whole Worker's env; the backend's types name only
 * the bindings it reads, so this one widens it back.
 */
export const coreBackground = (env: CoreEnv): CoreBackground =>
  env.CORE_BACKGROUND ?? createCoreBackground(env as unknown as WorkerEnv);
