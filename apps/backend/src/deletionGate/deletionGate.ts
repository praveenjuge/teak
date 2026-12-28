import { Effect } from "effect";
import { GateFailure, gateCall, runGate } from "./gateFailure";
import type { ObjectDeletionGate } from "./objectDeletionGate";
import { retrying } from "../http/retry";
import { purgeFileCache } from "../storage/fileCache";
import { retryingReads } from "../storage/r2Retry";
import { ObjectWriteBlockedError } from "../storage/writeBlocked";

export type ObjectGates = DurableObjectNamespace<ObjectDeletionGate>;

export interface DeletionGateEnv {
  BUCKET: R2Bucket;
  OBJECT_GATES?: ObjectGates;
}

export { ObjectWriteBlockedError } from "../storage/writeBlocked";

/** An R2Object as the gate sends it: `restoreObject` gives its methods back. */
export type StoredObject = Pick<
  R2Object,
  | "customMetadata"
  | "etag"
  | "httpEtag"
  | "httpMetadata"
  | "key"
  | "range"
  | "size"
  | "ssecKeyMd5"
  | "storageClass"
  | "uploaded"
  | "version"
> & {
  checksums: Omit<R2Checksums, "toJSON">;
  metadataHeaders: Record<string, string>;
};

export type GatePut = StoredObject | null;

/** A write's answer, or that the gate refused it. */
export type GateWrite<A> =
  { readonly blocked: false; readonly value: A } | { readonly blocked: true };

const gateFailed = (message: string) =>
  new GateFailure({ cause: new Error(message) });

const restoreObject = ({
  checksums,
  metadataHeaders,
  ...object
}: StoredObject): R2Object => ({
  ...object,
  checksums: {
    ...checksums,
    toJSON: () =>
      Object.fromEntries(
        Object.entries(checksums)
          .filter(([, checksum]) => checksum instanceof ArrayBuffer)
          .map(([algorithm, checksum]) => [
            algorithm,
            [...new Uint8Array(checksum as ArrayBuffer)]
              .map((byte) => byte.toString(16).padStart(2, "0"))
              .join(""),
          ])
      ),
  },
  writeHttpMetadata(headers: Headers) {
    for (const [name, item] of Object.entries(metadataHeaders)) {
      headers.set(name, item);
    }
  },
});

/**
 * A write's bytes as a stream: RPC sends at most 32 MiB of anything else. The
 * stream keeps its length, which R2 needs.
 */
const streamOf = (body: BodyInit | null | undefined): ReadableStream | null => {
  if (body === null || body === undefined) {
    return null;
  }
  return body instanceof ReadableStream ? body : new Response(body).body;
};

// A gate can fail a call while Cloudflare restarts or moves its Durable Object
// ("Connection closed: this Durable Object instance is no longer active",
// "Durable Object storage is no longer accessible"). Cloudflare marks those
// errors `retryable`, never together with `overloaded`, and documents retrying
// idempotent calls with a new stub. Freezing and the status check are
// idempotent; writes carry a body and are never retried.
const GATE_ATTEMPTS = 3;
const GATE_RETRY_DELAY_MS = 50;

const isRetryableGateError = (error: unknown): boolean => {
  const flags = error as { overloaded?: unknown; retryable?: unknown } | null;
  return (
    error instanceof Error &&
    flags?.retryable === true &&
    flags.overloaded !== true
  );
};

const askGate = <A>(
  env: DeletionGateEnv,
  key: string,
  ask: (gate: DurableObjectStub<ObjectDeletionGate>) => Promise<A>
) =>
  Effect.gen(function* () {
    const gates = env.OBJECT_GATES;
    if (!gates) {
      return yield* gateFailed("object_gate_not_configured");
    }
    return yield* retrying(() => ask(gates.get(gates.idFromName(key))), {
      attempts: GATE_ATTEMPTS,
      delayMs: (attempt) => GATE_RETRY_DELAY_MS * attempt,
      isRetryable: isRetryableGateError,
    }).pipe(Effect.mapError((cause) => new GateFailure({ cause })));
  });

/** Refuses every later write to the key; true once it can be deleted. */
export const freezeObject = (env: DeletionGateEnv, key: string) =>
  runGate(
    askGate(env, key, (gate) => gate.freeze()).pipe(
      // Cached copies are served without asking the gate (fileCache.ts).
      Effect.tap(() => purgeFileCache([key]))
    )
  );

export const objectIsFrozen = (env: DeletionGateEnv, key: string) =>
  runGate(askGate(env, key, (gate) => gate.isFrozen()));

const gatedBuckets = new WeakSet<R2Bucket>();

/**
 * The env every request, run, queue batch and cron runs with: reads retried
 * on R2's transient errors and writes fenced by the deletion gate. The
 * Worker's entry points (`index.ts`, `workflows/entrypoints.ts`) gate it
 * once, so no caller wraps the bucket itself; gating it again changes
 * nothing. Without OBJECT_GATES (some tests) writes go unfenced.
 */
export const gatedEnv = <Env extends DeletionGateEnv>(env: Env): Env => {
  if (!env.BUCKET || gatedBuckets.has(env.BUCKET)) {
    return env;
  }
  const reads = retryingReads(env.BUCKET);
  const bucket = env.OBJECT_GATES
    ? gatedBucket({ BUCKET: reads, OBJECT_GATES: env.OBJECT_GATES })
    : reads;
  gatedBuckets.add(bucket);
  return { ...env, BUCKET: bucket };
};

// Rollout must provision OBJECT_GATES and drain unfenced historical writers
// before account deletion is enabled; code cannot check the drain.
export function gatedBucket({
  BUCKET: raw,
  OBJECT_GATES: gates,
}: Required<DeletionGateEnv>): R2Bucket {
  const write = <A>(
    key: string,
    send: (
      gate: DurableObjectStub<ObjectDeletionGate>
    ) => PromiseLike<GateWrite<A>>
  ) =>
    Effect.gen(function* () {
      const answer = yield* gateCall(() =>
        send(gates.get(gates.idFromName(key)))
      );
      return answer.blocked
        ? yield* new GateFailure({ cause: new ObjectWriteBlockedError() })
        : answer.value;
    });
  const multipart = (key: string, uploadId: string): R2MultipartUpload => ({
    key,
    uploadId,
    uploadPart: (number, body) =>
      runGate(
        write(key, (gate) =>
          gate.uploadPart(key, uploadId, number, streamOf(body as BodyInit))
        )
      ),
    complete: (parts) =>
      runGate(
        write(key, (gate) => gate.completeUpload(key, uploadId, parts)).pipe(
          Effect.flatMap((object) =>
            object
              ? Effect.succeed(restoreObject(object))
              : Effect.fail(gateFailed("completed_object_missing"))
          )
        )
      ),
    abort: () =>
      runGate(
        write(key, (gate) => gate.abortUpload(key, uploadId)).pipe(
          Effect.asVoid
        )
      ),
  });
  return new Proxy(raw, {
    get(target, property) {
      if (property === "put") {
        return (
          key: string,
          body: BodyInit | null,
          options: R2PutOptions = {}
        ) =>
          runGate(
            write(key, (gate) => gate.put(key, streamOf(body), options)).pipe(
              Effect.map((object) => object && restoreObject(object))
            )
          );
      }
      if (property === "createMultipartUpload") {
        return (key: string, options: R2MultipartOptions = {}) =>
          runGate(
            write(key, (gate) => gate.createUpload(key, options)).pipe(
              Effect.map((uploadId) => multipart(key, uploadId))
            )
          );
      }
      if (property === "resumeMultipartUpload") {
        return multipart;
      }
      if (property === "delete") {
        return (keys: string | string[]) =>
          runGate(
            Effect.gen(function* () {
              yield* gateCall(() => raw.delete(keys));
              yield* purgeFileCache(typeof keys === "string" ? [keys] : keys);
            })
          );
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
