import { Effect } from "effect";
import { GateFailure, gateCall, runGate } from "./gateFailure";
import { deserialize, serialize } from "./gateWire";
import type { ObjectDeletionGate } from "./objectDeletionGate";
import { retrying } from "./retry";
import { purgeFileCache } from "./storage/fileCache";
import { retryingReads } from "./storage/r2Retry";
import { ObjectWriteBlockedError } from "./storage/writeBlocked";

export type ObjectGates = DurableObjectNamespace<ObjectDeletionGate>;

export interface DeletionGateEnv {
  BUCKET: R2Bucket;
  OBJECT_GATES?: ObjectGates;
}

export { ObjectWriteBlockedError } from "./storage/writeBlocked";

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
  | { readonly blocked: false; readonly value: A }
  | { readonly blocked: true };

const gateFailed = (message: string) =>
  new GateFailure({ cause: new Error(message) });

const restoreObject = (value: unknown): R2Object | null => {
  if (value === null) {
    return null;
  }
  const { metadataHeaders, ...object } = value as R2Object & {
    metadataHeaders: [string, string][];
  };
  const checksums = object.checksums ?? {};
  return {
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
      for (const [name, item] of metadataHeaders) {
        headers.set(name, item);
      }
    },
  };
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

const gateStatus = (
  env: DeletionGateEnv,
  key: string,
  path: "freeze" | "status"
) =>
  runGate(
    Effect.gen(function* () {
      const gates = env.OBJECT_GATES;
      if (!gates) {
        return yield* gateFailed("object_gate_not_configured");
      }
      const response = yield* retrying(
        () =>
          gates
            .get(gates.idFromName(key))
            .fetch(
              `https://object-gate/${path}`,
              path === "freeze" ? { method: "POST" } : undefined
            ),
        {
          attempts: GATE_ATTEMPTS,
          delayMs: (attempt) => GATE_RETRY_DELAY_MS * attempt,
          isRetryable: isRetryableGateError,
        }
      ).pipe(Effect.mapError((cause) => new GateFailure({ cause })));
      if (!response.ok) {
        return yield* gateFailed("object_gate_unavailable");
      }
      const status = yield* gateCall(() =>
        response.json<{ frozen: boolean }>()
      );
      if (path === "freeze") {
        // Cached copies are served without asking the gate (fileCache.ts).
        yield* purgeFileCache([key]);
      }
      return status.frozen === true;
    })
  );

export const freezeObject = (env: DeletionGateEnv, key: string) =>
  gateStatus(env, key, "freeze");
export const objectIsFrozen = (env: DeletionGateEnv, key: string) =>
  gateStatus(env, key, "status");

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
  const write = Effect.fnUntraced(function* (
    key: string,
    op: "abort" | "complete" | "create" | "part" | "put",
    body?: BodyInit | null,
    headers: Record<string, string> = {}
  ) {
    const response = yield* gateCall(() =>
      gates.get(gates.idFromName(key)).fetch(`https://object-gate/${op}`, {
        method: "POST",
        body,
        headers: { "x-key": key, ...headers },
      })
    );
    if (response.status === 409) {
      yield* gateCall(() => response.body?.cancel());
      return yield* new GateFailure({ cause: new ObjectWriteBlockedError() });
    }
    if (!response.ok) {
      return yield* gateFailed(`object_gate_write_${response.status}`);
    }
    return yield* deserialize<unknown>(yield* gateCall(() => response.text()));
  });
  const multipart = (key: string, uploadId: string): R2MultipartUpload => ({
    key,
    uploadId,
    uploadPart: (number, body) =>
      runGate(
        Effect.gen(function* () {
          return (yield* write(key, "part", body as BodyInit, {
            "x-upload-id": uploadId,
            "x-part": String(number),
          })) as R2UploadedPart;
        })
      ),
    complete: (parts) =>
      runGate(
        Effect.gen(function* () {
          const object = restoreObject(
            yield* write(key, "complete", JSON.stringify(parts), {
              "x-upload-id": uploadId,
            })
          );
          if (!object) {
            return yield* gateFailed("completed_object_missing");
          }
          return object;
        })
      ),
    abort: () =>
      runGate(
        write(key, "abort", null, { "x-upload-id": uploadId }).pipe(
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
            serialize(options).pipe(
              Effect.flatMap((wired) =>
                write(key, "put", body, { "x-options": wired })
              ),
              Effect.map(restoreObject)
            )
          );
      }
      if (property === "createMultipartUpload") {
        return (key: string, options: R2MultipartOptions = {}) =>
          runGate(
            Effect.gen(function* () {
              const result = (yield* write(key, "create", null, {
                "x-options": yield* serialize(options),
              })) as { uploadId: string };
              return multipart(key, result.uploadId);
            })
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
