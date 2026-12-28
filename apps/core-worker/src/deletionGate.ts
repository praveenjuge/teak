import { Clock, Data, Effect, Result } from "effect";
import { tryCall } from "./boundary/call";
import { InvalidOpInput } from "./opFailure";
import { retrying } from "./retry";
import { uuidUnsafe } from "./services/crypto";
import { takeIsolateStart } from "./startup/isolate";
import { purgeFileCache } from "./storage/fileCache";
import { isMissingMultipartUpload } from "./storage/missingMultipartUpload";
import { retryingReads } from "./storage/r2Retry";
import { ObjectWriteBlockedError } from "./storage/writeBlocked";

export interface DeletionGateEnv {
  BUCKET: R2Bucket;
  OBJECT_GATES?: DurableObjectNamespace;
}

export { ObjectWriteBlockedError } from "./storage/writeBlocked";

type WireValue =
  | null
  | string
  | number
  | boolean
  | ["date", string]
  | ["headers", [string, string][]]
  | ["buffer", number[]]
  | ["array", WireValue[]]
  | ["object", [string, WireValue][]];

class GateFailure extends Data.TaggedError("GateFailure")<{ cause: unknown }> {}

const gateFailed = (message: string) =>
  new GateFailure({ cause: new Error(message) });

type Wired<A> = Result.Result<A, GateFailure>;

const encode = (value: unknown): Wired<WireValue> => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return Result.succeed(value);
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return Result.succeed(value);
  }
  if (value instanceof Date) {
    return Result.succeed(["date", value.toISOString()]);
  }
  if (value instanceof Headers) {
    return Result.succeed(["headers", [...value.entries()]]);
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const bytes =
      value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return Result.succeed(["buffer", [...bytes]]);
  }
  if (Array.isArray(value)) {
    return Result.map(
      Result.all(value.map((item) => encode(item ?? null))),
      (items): WireValue => ["array", items]
    );
  }
  if (
    typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  ) {
    return Result.map(
      Result.all(
        Object.entries(value)
          .filter(([, item]) => item !== undefined)
          .map(([key, item]) =>
            Result.map(encode(item), (wired): [string, WireValue] => [
              key,
              wired,
            ])
          )
      ),
      (entries): WireValue => ["object", entries]
    );
  }
  return Result.fail(gateFailed("unsupported_object_gate_wire_value"));
};
const decode = (value: WireValue): Wired<unknown> => {
  if (!Array.isArray(value)) {
    return Result.succeed(value);
  }
  switch (value[0]) {
    case "date":
      return Result.succeed(new Date(value[1]));
    case "headers":
      return Result.succeed(new Headers(value[1]));
    case "buffer":
      return Result.succeed(Uint8Array.from(value[1]).buffer);
    case "array":
      return Result.all(value[1].map(decode));
    case "object":
      return Result.map(
        Result.all(
          value[1].map(([key, item]) =>
            Result.map(decode(item), (read) => [key, read] as const)
          )
        ),
        Object.fromEntries
      );
    default:
      return Result.fail(
        new GateFailure({
          cause: new InvalidOpInput("invalid_object_gate_wire_value"),
        })
      );
  }
};
const serialize = (value: unknown): Effect.Effect<string, GateFailure> =>
  Effect.fromResult(
    Result.map(encode(value), (wired) => JSON.stringify(wired))
  );
const deserialize = <T>(value: string): Effect.Effect<T, GateFailure> =>
  Effect.fromResult(
    Result.try({
      try: () => JSON.parse(value) as WireValue,
      catch: (cause) => new GateFailure({ cause }),
    }).pipe(Result.flatMap(decode))
  ) as Effect.Effect<T, GateFailure>;
/** The options a write's `x-options` header carries. */
const optionsOf = <T extends object>(request: Request) => {
  const wired = request.headers.get("x-options");
  return wired === null ? Effect.succeed({} as T) : deserialize<T>(wired);
};
const objectResponse = Effect.fnUntraced(function* (object: R2Object | null) {
  if (!object) {
    return new Response("null", {
      headers: { "content-type": "application/json" },
    });
  }
  const headers = new Headers();
  object.writeHttpMetadata?.(headers);
  return new Response(
    yield* serialize({
      key: object.key,
      version: object.version,
      size: object.size,
      etag: object.etag,
      httpEtag: object.httpEtag,
      uploaded: object.uploaded,
      checksums: Object.fromEntries(
        ["md5", "sha1", "sha256", "sha384", "sha512"].map((algorithm) => [
          algorithm,
          object.checksums?.[algorithm as keyof R2StringChecksums],
        ])
      ),
      httpMetadata: object.httpMetadata,
      customMetadata: object.customMetadata,
      range: object.range,
      storageClass: object.storageClass,
      ssecKeyMd5: object.ssecKeyMd5,
      metadataHeaders: [...headers.entries()],
    }),
    { headers: { "content-type": "application/json" } }
  );
});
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

/**
 * How long a write's lease blocks a freeze. A write that throws leaves its
 * lease set, because R2 may still commit it; a day later R2 has settled it
 * either way, so the key can be frozen and deleted. The lease only holds off
 * deletion: a retry of the same write is still let through.
 */
export const WRITE_LEASE_MS = 24 * 60 * 60 * 1000;

/**
 * Durable state of one object key's gate. `active` holds the token of the
 * admitted multipart create, complete or abort, which run one at a time, and
 * `activeSince` when it was admitted. Leases written before `activeSince`
 * existed get it from the first freeze that sees them. `leases` holds one
 * lease per put or multipart part in flight (token to start time): an
 * upload's parts go up side by side, and a put that failed must not refuse
 * its own retry. Only a freeze waits for them.
 */
interface GateState {
  active: string;
  activeSince: number;
  failedSince: number;
  frozen: true;
  leases: Record<string, number>;
  uploadId: string;
  uploadKey: string;
}

type GateStorage = Pick<DurableObjectTransaction, "get">;
type GateTransaction = Pick<DurableObjectTransaction, "delete" | "get" | "put">;

const binding = <A>(run: () => PromiseLike<A> | A) =>
  tryCall({ try: run, catch: (cause) => new GateFailure({ cause }) });

// Durable Object storage awaits a Promise for each transaction attempt.
const runGate = <A>(effect: Effect.Effect<A, GateFailure>) =>
  Effect.runPromise(effect.pipe(Effect.mapError((error) => error.cause)));

const readGate = <K extends keyof GateState>(storage: GateStorage, key: K) =>
  binding(() => storage.get<GateState[K]>(key));

const openLeases = Effect.fnUntraced(function* (
  txn: GateTransaction,
  now: number
) {
  const failedSince = yield* readGate(txn, "failedSince");
  const failedRecently =
    failedSince !== undefined && now - failedSince < WRITE_LEASE_MS;
  if (failedSince !== undefined && !failedRecently) {
    yield* binding(() => txn.delete("failedSince"));
  }
  const leases = yield* readGate(txn, "leases");
  if (!leases) {
    return failedRecently;
  }
  const open = Object.entries(leases).filter(
    ([, since]) => now - since < WRITE_LEASE_MS
  );
  if (open.length === 0) {
    yield* binding(() => txn.delete("leases"));
    return failedRecently;
  }
  if (open.length !== Object.keys(leases).length) {
    yield* binding(() => txn.put("leases", Object.fromEntries(open)));
  }
  return true;
});

const isLeasedWrite = (op: GateWrite): op is "part" | "put" =>
  op === "part" || op === "put";

const GATE_WRITES = ["abort", "complete", "create", "part", "put"] as const;
type GateWrite = (typeof GATE_WRITES)[number];

const isGateWrite = (op: string): op is GateWrite =>
  (GATE_WRITES as readonly string[]).includes(op);

export class ObjectDeletionGate {
  private readonly state: DurableObjectState;
  private readonly env: DeletionGateEnv;
  constructor(state: DurableObjectState, env: DeletionGateEnv) {
    takeIsolateStart();
    this.state = state;
    this.env = env;
  }
  private transaction<A>(
    work: (txn: GateTransaction) => Effect.Effect<A, GateFailure>
  ) {
    return binding(() =>
      this.state.storage.transaction((txn) => runGate(work(txn)))
    );
  }
  private abortUpload(key: string, uploadId: string) {
    return binding(() =>
      this.env.BUCKET.resumeMultipartUpload(key, uploadId).abort()
    ).pipe(
      Effect.catchIf(
        (error) => isMissingMultipartUpload(error.cause),
        () => Effect.void
      )
    );
  }
  private forgetUpload(uploadId: string) {
    const { storage } = this.state;
    return Effect.gen(function* () {
      if ((yield* readGate(storage, "uploadId")) === uploadId) {
        yield* binding(() => storage.delete(["uploadId", "uploadKey"]));
      }
    });
  }
  private freeze() {
    return Effect.gen({ self: this }, function* () {
      const storage = this.state.storage;
      const activeWrite = Effect.fnUntraced(function* (txn: GateTransaction) {
        if (!(yield* readGate(txn, "active"))) {
          return false;
        }
        const since = yield* readGate(txn, "activeSince");
        const now = yield* Clock.currentTimeMillis;
        if (since === undefined) {
          yield* binding(() => txn.put("activeSince", now));
          return true;
        }
        if (now - since < WRITE_LEASE_MS) {
          return true;
        }
        yield* binding(() => txn.delete(["active", "activeSince"]));
        return false;
      });
      const busy = yield* this.transaction(
        Effect.fnUntraced(function* (txn: GateTransaction) {
          yield* binding(() => txn.put("frozen", true));
          const writing = yield* activeWrite(txn);
          const leased = yield* openLeases(txn, yield* Clock.currentTimeMillis);
          return writing || leased;
        })
      );
      if (!busy) {
        const uploadId = yield* readGate(storage, "uploadId");
        const uploadKey = yield* readGate(storage, "uploadKey");
        if (uploadId && uploadKey) {
          yield* this.abortUpload(uploadKey, uploadId);
          yield* binding(() => storage.delete(["uploadId", "uploadKey"]));
        }
      }
      return Response.json({ frozen: !busy });
    });
  }
  private readonly writes: Record<
    GateWrite,
    (key: string, request: Request) => Effect.Effect<Response, GateFailure>
  > = {
    put: (key, request) =>
      Effect.gen({ self: this }, function* () {
        const options = yield* optionsOf<R2PutOptions>(request);
        return yield* objectResponse(
          yield* binding(() => this.env.BUCKET.put(key, request.body, options))
        );
      }),
    create: (key, request) =>
      Effect.gen({ self: this }, function* () {
        const options = yield* optionsOf<R2MultipartOptions>(request);
        const previous = yield* readGate(this.state.storage, "uploadId");
        if (previous) {
          return new Response(yield* serialize({ uploadId: previous }));
        }
        const upload = yield* binding(() =>
          this.env.BUCKET.createMultipartUpload(key, options)
        );
        yield* binding(() =>
          this.state.storage.put({
            uploadId: upload.uploadId,
            uploadKey: key,
          })
        );
        return new Response(yield* serialize({ uploadId: upload.uploadId }));
      }),
    part: (key, request) =>
      Effect.gen({ self: this }, function* () {
        const part = yield* binding(() =>
          this.env.BUCKET.resumeMultipartUpload(
            key,
            request.headers.get("x-upload-id") ?? ""
          ).uploadPart(
            Number(request.headers.get("x-part")),
            request.body ?? new Uint8Array()
          )
        );
        return new Response(
          yield* serialize({ partNumber: part.partNumber, etag: part.etag })
        );
      }),
    complete: (key, request) =>
      Effect.gen({ self: this }, function* () {
        const uploadId = request.headers.get("x-upload-id") ?? "";
        const parts = yield* binding(() => request.json<R2UploadedPart[]>());
        const object = yield* binding(() =>
          this.env.BUCKET.resumeMultipartUpload(key, uploadId).complete(parts)
        );
        yield* this.forgetUpload(uploadId);
        return yield* objectResponse(object);
      }),
    abort: (key, request) =>
      Effect.gen({ self: this }, function* () {
        const uploadId = request.headers.get("x-upload-id") ?? "";
        yield* this.abortUpload(key, uploadId);
        yield* this.forgetUpload(uploadId);
        return new Response(yield* serialize({ ok: true }));
      }),
  };
  fetch(request: Request): Promise<Response> {
    return runGate(
      Effect.gen({ self: this }, function* () {
        const op = new URL(request.url).pathname.slice(1);
        if (op === "status") {
          return Response.json({
            frozen: (yield* readGate(this.state.storage, "frozen")) === true,
          });
        }
        if (op === "freeze") {
          return yield* this.freeze();
        }
        const key = request.headers.get("x-key");
        if (!key) {
          return new Response("missing_key", { status: 400 });
        }
        if (!isGateWrite(op)) {
          yield* binding(() => request.body?.cancel());
          return new Response("invalid_gate_operation", { status: 400 });
        }
        const token = uuidUnsafe();
        const admitted = yield* this.transaction(
          Effect.fnUntraced(function* (txn: GateTransaction) {
            if (
              (op !== "abort" && (yield* readGate(txn, "frozen"))) ||
              (yield* readGate(txn, "active"))
            ) {
              return false;
            }
            const now = yield* Clock.currentTimeMillis;
            if (isLeasedWrite(op)) {
              const leases = (yield* readGate(txn, "leases")) ?? {};
              yield* binding(() =>
                txn.put("leases", { ...leases, [token]: now })
              );
              return true;
            }
            yield* binding(() => txn.put({ active: token, activeSince: now }));
            return true;
          })
        );
        if (!admitted) {
          yield* binding(() => request.body?.cancel());
          return new Response("object_write_fenced_or_busy", { status: 409 });
        }
        // A put or part that throws may still land in R2, so deletion waits a
        // day from its start; that is kept as one `failedSince`, so retries that
        // keep failing don't grow the lease map.
        const settle = (failed: boolean) =>
          this.transaction(
            Effect.fnUntraced(function* (txn: GateTransaction) {
              const { [token]: since, ...rest } =
                (yield* readGate(txn, "leases")) ?? {};
              if (Object.keys(rest).length > 0) {
                yield* binding(() => txn.put("leases", rest));
              } else {
                yield* binding(() => txn.delete("leases"));
              }
              if (failed && since !== undefined) {
                const previous = (yield* readGate(txn, "failedSince")) ?? 0;
                yield* binding(() =>
                  txn.put("failedSince", Math.max(previous, since))
                );
              }
            })
          );
        const response = yield* this.writes[op](key, request).pipe(
          Effect.onError(() =>
            isLeasedWrite(op) ? settle(true).pipe(Effect.ignore) : Effect.void
          )
        );
        if (isLeasedWrite(op)) {
          yield* settle(false);
          return response;
        }
        yield* this.transaction(
          Effect.fnUntraced(function* (txn: GateTransaction) {
            if ((yield* readGate(txn, "active")) === token) {
              yield* binding(() => txn.delete(["active", "activeSince"]));
            }
          })
        );
        return response;
      })
    );
  }
}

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
      const status = yield* binding(() => response.json<{ frozen: boolean }>());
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
    op: GateWrite,
    body?: BodyInit | null,
    headers: Record<string, string> = {}
  ) {
    const response = yield* binding(() =>
      gates.get(gates.idFromName(key)).fetch(`https://object-gate/${op}`, {
        method: "POST",
        body,
        headers: { "x-key": key, ...headers },
      })
    );
    if (response.status === 409) {
      yield* binding(() => response.body?.cancel());
      return yield* new GateFailure({ cause: new ObjectWriteBlockedError() });
    }
    if (!response.ok) {
      return yield* gateFailed(`object_gate_write_${response.status}`);
    }
    return yield* deserialize<unknown>(yield* binding(() => response.text()));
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
              yield* binding(() => raw.delete(keys));
              yield* purgeFileCache(typeof keys === "string" ? [keys] : keys);
            })
          );
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
