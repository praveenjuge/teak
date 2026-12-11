import {
  filesExportKeyRoot,
  filesUserKeyRoot,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import { Effect, Schema } from "effect";
import type { CoreBackgroundEnv } from "../../coreBackground";
import { type DeletionGateEnv, gatedEnv } from "../../deletionGate";
import type { CoreOps as CoreOpsEntrypoint } from "../../index";
import {
  type FilesErrorCode,
  type FilesOpOutcome,
  filesOpOutcome,
  nowInSeconds,
  type SignedUploadUrl,
  signMultipartPartUrl,
  signUploadUrl,
} from "../../protocol";
import type { ReadEnv } from "../reads/context";
import { runRejectingAsThrown } from "./causeMessage";

// The backend's two ways into the Core Worker's half of this Worker. Ops
// (R2, Workers AI, Vectorize, Containers) go to its `CoreOps` entrypoint over
// the `CORE` self-binding, a fresh invocation, so heavy work never runs on a
// vault's thread. Starting Workflows, looking up how runs ended and queueing
// the AI backfill are plain calls (src/coreBackground.ts) on this Worker's
// own bindings.

/**
 * The `CoreOps` entrypoint (src/index.ts) over the `CORE` self-binding: one
 * typed method per op, answering its result or throwing a `FilesOpError`.
 */
export type CoreOps = Omit<CoreOpsEntrypoint, "ctx" | "env" | "fetch">;

/** How long the backend waits for an op that names no timeout of its own. */
export const CORE_OP_TIMEOUT_MS = 120_000;

export interface CoreEnv
  extends Pick<
      ReadEnv,
      "CORE" | "FILES_BASE" | "FILES_SIGNING_SECRET" | "R2_KEY_PREFIX"
    >,
    Partial<DeletionGateEnv>,
    CoreBackgroundEnv {}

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

/** A Core Worker call or signature threw; `cause` is what it threw. */
export class CoreCallFailed extends Schema.TaggedError<CoreCallFailed>()(
  "CoreCallFailed",
  { cause: Schema.Defect() }
) {}

/**
 * `callCoreWorkerOp`: one call on the `CoreOps` entrypoint, such as
 * `(core) => core.embedUpsert(params)`. A decline in `declineCodes` answers;
 * a timeout, a lost call and every other failure fail, so the caller's
 * retries apply.
 */
export const coreOp = <Result>(
  env: CoreEnv,
  call: (core: CoreOps) => Promise<Result>,
  {
    declineCodes,
    timeoutMs = CORE_OP_TIMEOUT_MS,
  }: { declineCodes?: readonly FilesErrorCode[]; timeoutMs?: number } = {}
): Effect.Effect<FilesOpOutcome<Result>, CoreCallFailed> =>
  Effect.try({
    try: () => coreWorker(env).core,
    catch: (cause) => new CoreCallFailed({ cause }),
  }).pipe(
    Effect.flatMap((core) =>
      Effect.tryPromise({
        try: () => filesOpOutcome(() => call(core), declineCodes),
        catch: (cause) => new CoreCallFailed({ cause }),
      })
    ),
    Effect.timeoutOrElse({
      duration: timeoutMs,
      orElse: () =>
        Effect.fail(
          new CoreCallFailed({ cause: new Error("core_op_timeout") })
        ),
    })
  );

/** `coreOp` as a Promise, rejecting with what the call threw. */
export const callCoreOp = <Result>(
  ...args: Parameters<typeof coreOp<Result>>
): Promise<FilesOpOutcome<Result>> => runRejectingAsThrown(coreOp(...args));

/** `signedUploadUrl`: a URL a client PUTs one object to. */
export const uploadUrl = Effect.fn("core.uploadUrl")(function* (
  env: CoreEnv,
  args: {
    contentType: string | null;
    key: string;
    size?: number | null;
    ttlSeconds?: number;
  },
  nowSeconds = nowInSeconds()
): Effect.fn.Return<SignedUploadUrl, CoreCallFailed> {
  const { base, secret } = yield* inNamespace(env, args.key);
  return yield* Effect.tryPromise({
    try: () => signUploadUrl({ base, secret, ...args }, nowSeconds),
    catch: (cause) => new CoreCallFailed({ cause }),
  });
});

/** `signedMultipartPartUrl`: a URL a client PUTs one part to. */
export const multipartPartUrl = Effect.fn("core.multipartPartUrl")(function* (
  env: CoreEnv,
  args: {
    key: string;
    partNumber: number;
    size?: number | null;
    ttlSeconds?: number;
    uploadId: string;
  },
  nowSeconds = nowInSeconds()
): Effect.fn.Return<string, CoreCallFailed> {
  const { base, secret } = yield* inNamespace(env, args.key);
  return yield* Effect.tryPromise({
    try: () => signMultipartPartUrl({ base, secret, ...args }, nowSeconds),
    catch: (cause) => new CoreCallFailed({ cause }),
  });
});

/** `multipartPartUrl` as a Promise, rejecting with what signing threw. */
export const signedMultipartPartUrl = (
  ...args: Parameters<typeof multipartPartUrl>
): Promise<string> => runRejectingAsThrown(multipartPartUrl(...args));

/** The Core Worker's signing config, once `key` is one Teak built. */
const inNamespace = (env: CoreEnv, key: string) =>
  Effect.try({
    try: () => {
      const worker = coreWorker(env);
      assertKeyInNamespace(env, key);
      return worker;
    },
    catch: (cause) => new CoreCallFailed({ cause }),
  });

/**
 * Stores bytes the backend holds (an onboarding file, an email attachment)
 * straight in the bucket, through the deletion gate.
 */
export const storeObject = Effect.fn("core.storeObject")(function* (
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
): Effect.fn.Return<
  { etag: string; key: string; size: number },
  CoreCallFailed
> {
  const BUCKET = yield* Effect.try({
    try: () => {
      assertKeyInNamespace(env, key);
      if (!env.BUCKET) {
        throw new Error("files_worker_not_configured");
      }
      return gatedEnv(env as DeletionGateEnv).BUCKET;
    },
    catch: (cause) => new CoreCallFailed({ cause }),
  });
  const stored = yield* Effect.tryPromise({
    try: () =>
      Promise.resolve().then(() =>
        BUCKET.put(key, body, {
          httpMetadata: contentType ? { contentType } : undefined,
        })
      ),
    catch: (cause) => new CoreCallFailed({ cause }),
  });
  return { etag: stored.httpEtag, key, size: stored.size };
});

/** `storeObject` as a Promise, rejecting with what the bucket threw. */
export const putObject = (
  ...args: Parameters<typeof storeObject>
): Promise<{ etag: string; key: string; size: number }> =>
  runRejectingAsThrown(storeObject(...args));
