import {
  type DispatchItem,
  type DispatchResult,
  type FilesAiUsageAttribution,
  type FilesEnvelope,
  type FilesErrorCode,
  type FilesNetworkOp,
  type FilesNetworkOpParams,
  type FilesNetworkOpResult,
  type FilesOpOutcome,
  filesExportKeyRoot,
  filesOpTimeoutMs,
  filesUserKeyRoot,
  nowInSeconds,
  parseFilesKeyPrefix,
  readFilesOpOutcome,
  SIGNED_REQUEST_HEADERS,
  type SignedUploadUrl,
  signFilesOpRequest,
  signMultipartPartUrl,
  signUploadUrl,
} from "@teak/files-protocol";
import type { ReadEnv } from "../reads/context";

// teak-api's two ways into the Core Worker. Ops (R2, Workers AI, Vectorize,
// Containers) go over the `CORE` service binding as the same signed requests
// Convex sends over the internet (`storage/coreWorkerClient.ts`), so the
// Worker checks them the same way. Starting Workflows, looking up how runs
// ended and queueing the AI backfill go to its `TeakApiBackground`
// entrypoint over `CORE_BACKGROUND`, which needs no signature.

/** How a run a vault sent ended (the Core Worker's `RunEnding`). */
export type RunEnding = { instanceId: string } & (
  | { error: string; status: "errored" }
  | { status: "complete" }
  | { status: "running" }
);

/** The Core Worker's `TeakApiBackground` entrypoint (src/teakApiBackground.ts). */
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

export interface CoreEnv
  extends Pick<
    ReadEnv,
    "CORE" | "FILES_BASE" | "FILES_SIGNING_SECRET" | "R2_KEY_PREFIX"
  > {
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

/** `isCoreWorkerConfigured`: ops can be signed and sent. */
export const isCoreConfigured = (env: CoreEnv): boolean =>
  Boolean(env.CORE && env.FILES_BASE && env.FILES_SIGNING_SECRET);

const coreWorker = (env: CoreEnv) => {
  const { CORE, FILES_BASE, FILES_SIGNING_SECRET } = env;
  if (!(CORE && FILES_BASE && FILES_SIGNING_SECRET)) {
    throw new Error("files_worker_not_configured");
  }
  return { base: FILES_BASE, fetcher: CORE, secret: FILES_SIGNING_SECRET };
};

/**
 * `callCoreWorkerOp`: one op, its params and result typed by its entry in
 * `FILES_NETWORK_OP_SPECS`. Network failures and every answer that is
 * neither a result nor a decline throw, so the caller's retries apply.
 */
export const callCoreOp = async <Op extends FilesNetworkOp>(
  env: CoreEnv,
  spec: {
    declineCodes?: readonly FilesErrorCode[];
    op: Op;
    params: FilesNetworkOpParams<Op> & FilesAiUsageAttribution;
    timeoutMs?: number;
  }
): Promise<FilesOpOutcome<FilesNetworkOpResult<Op>>> => {
  const { base, fetcher, secret } = coreWorker(env);
  const signed = await signFilesOpRequest({
    base,
    op: spec.op,
    params: { ...spec.params },
    secret,
  });
  let response: Response;
  try {
    response = await fetcher.fetch(signed.url, {
      body: signed.body,
      headers: signed.headers,
      method: signed.method,
      redirect: "manual",
      signal: AbortSignal.timeout(spec.timeoutMs ?? filesOpTimeoutMs(spec.op)),
    });
  } catch (error) {
    throw new Error(
      `files_worker_network_error:${error instanceof Error ? error.message : String(error)}`
    );
  }
  const envelope = (await response.json().catch(() => null)) as FilesEnvelope<
    FilesNetworkOpResult<Op>
  > | null;
  return readFilesOpOutcome(envelope, response.status, spec.declineCodes);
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
 * `putObjectViaCoreWorker`: stores bytes the backend holds (an onboarding
 * file, an email attachment), through the Worker's signed upload route.
 */
export const putObject = async (
  env: CoreEnv,
  {
    body,
    contentType,
    key,
    signal,
  }: {
    body: Blob | ArrayBuffer | Uint8Array;
    contentType: string;
    key: string;
    signal?: AbortSignal;
  }
): Promise<{ etag: string; key: string; size: number }> => {
  const { fetcher } = coreWorker(env);
  const signed = await signedUploadUrl(env, {
    contentType: contentType || null,
    key,
  });
  const response = await fetcher.fetch(signed.url, {
    body: body instanceof Uint8Array ? new Uint8Array(body) : body,
    headers: {
      "content-type": contentType,
      [SIGNED_REQUEST_HEADERS.requestId]: crypto.randomUUID(),
    },
    method: "PUT",
    signal,
  });
  const envelope = (await response.json().catch(() => null)) as FilesEnvelope<{
    etag: string;
    key: string;
    size: number;
  }> | null;
  if (!(response.ok && envelope?.ok)) {
    throw new Error(`files_worker_upload_error:${response.status}`);
  }
  return envelope.data;
};

/** The Core Worker's background entrypoint, or a throw where none is bound. */
export const coreBackground = (env: CoreEnv): CoreBackground => {
  if (!env.CORE_BACKGROUND) {
    throw new Error("core_background_not_configured");
  }
  return env.CORE_BACKGROUND;
};
