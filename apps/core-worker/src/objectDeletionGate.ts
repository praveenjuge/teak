import { DurableObject } from "cloudflare:workers";
import { Clock, Effect } from "effect";
import type {
  DeletionGateEnv,
  GatePut,
  GateWrite,
  StoredObject,
} from "./deletionGate";
import { type GateFailure, gateCall, runGate } from "./gateFailure";
import { optionsOf, serialize } from "./gateWire";
import { uuidUnsafe } from "./services/crypto";
import { takeIsolateStart } from "./startup/isolate";
import { isMissingMultipartUpload } from "./storage/missingMultipartUpload";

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

const readGate = <K extends keyof GateState>(storage: GateStorage, key: K) =>
  gateCall(() => storage.get<GateState[K]>(key));

const openLeases = Effect.fnUntraced(function* (
  txn: GateTransaction,
  now: number
) {
  const failedSince = yield* readGate(txn, "failedSince");
  const failedRecently =
    failedSince !== undefined && now - failedSince < WRITE_LEASE_MS;
  if (failedSince !== undefined && !failedRecently) {
    yield* gateCall(() => txn.delete("failedSince"));
  }
  const leases = yield* readGate(txn, "leases");
  if (!leases) {
    return failedRecently;
  }
  const open = Object.entries(leases).filter(
    ([, since]) => now - since < WRITE_LEASE_MS
  );
  if (open.length === 0) {
    yield* gateCall(() => txn.delete("leases"));
    return failedRecently;
  }
  if (open.length !== Object.keys(leases).length) {
    yield* gateCall(() => txn.put("leases", Object.fromEntries(open)));
  }
  return true;
});

/** What R2 answered, as plain values: an R2Object can't cross RPC. */
const storedObject = (object: R2Object): StoredObject => {
  const metadata = new Headers();
  object.writeHttpMetadata?.(metadata);
  const { md5, sha1, sha256, sha384, sha512 } = object.checksums ?? {};
  return {
    checksums: { md5, sha1, sha256, sha384, sha512 },
    customMetadata: object.customMetadata,
    etag: object.etag,
    httpEtag: object.httpEtag,
    httpMetadata: object.httpMetadata,
    key: object.key,
    metadataHeaders: Object.fromEntries(metadata.entries()),
    range: object.range,
    size: object.size,
    ssecKeyMd5: object.ssecKeyMd5,
    storageClass: object.storageClass,
    uploaded: object.uploaded,
    version: object.version,
  };
};

const cancel = (body: ReadableStream | null) => gateCall(() => body?.cancel());

/**
 * One object key's gate: every write to the key goes through it, and once the
 * key is frozen for deletion no write is let through again. Called over RPC by
 * `gatedBucket`, `freezeObject` and `objectIsFrozen` (src/deletionGate.ts).
 */
export class ObjectDeletionGate extends DurableObject<DeletionGateEnv> {
  constructor(ctx: DurableObjectState, env: DeletionGateEnv) {
    super(ctx, env);
    takeIsolateStart();
  }

  /** Whether the key is frozen for deletion. */
  isFrozen(): Promise<boolean> {
    return runGate(
      Effect.map(
        readGate(this.ctx.storage, "frozen"),
        (frozen) => frozen === true
      )
    );
  }

  /**
   * Refuses every later write. Answers whether the object can be deleted now:
   * false while a write that was let through may still land.
   */
  freeze(): Promise<boolean> {
    return runGate(this.freezeKey());
  }

  put(
    key: string,
    body: ReadableStream | null,
    options: R2PutOptions
  ): Promise<GateWrite<GatePut>> {
    return this.leased(
      body,
      Effect.map(
        gateCall(() => this.env.BUCKET.put(key, body, options)),
        // R2 answers null when the options' `onlyIf` doesn't hold.
        (object: R2Object | null) => object && storedObject(object)
      )
    );
  }

  uploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    body: ReadableStream | null
  ): Promise<GateWrite<R2UploadedPart>> {
    return this.leased(
      body,
      Effect.map(
        gateCall(() =>
          this.env.BUCKET.resumeMultipartUpload(key, uploadId).uploadPart(
            partNumber,
            body ?? new Uint8Array()
          )
        ),
        (part) => ({ etag: part.etag, partNumber: part.partNumber })
      )
    );
  }

  /** The key's open multipart upload, or a new one: its upload ID. */
  createUpload(
    key: string,
    options: R2MultipartOptions
  ): Promise<GateWrite<string>> {
    const { storage } = this.ctx;
    const { BUCKET } = this.env;
    return this.alone(
      Effect.gen(function* () {
        const previous = yield* readGate(storage, "uploadId");
        if (previous) {
          return previous;
        }
        const { uploadId } = yield* gateCall(() =>
          BUCKET.createMultipartUpload(key, options)
        );
        yield* gateCall(() => storage.put({ uploadId, uploadKey: key }));
        return uploadId;
      })
    );
  }

  completeUpload(
    key: string,
    uploadId: string,
    parts: R2UploadedPart[]
  ): Promise<GateWrite<GatePut>> {
    return this.alone(
      Effect.gen({ self: this }, function* () {
        const object: R2Object | null = yield* gateCall(() =>
          this.env.BUCKET.resumeMultipartUpload(key, uploadId).complete(parts)
        );
        yield* this.forgetUpload(uploadId);
        return object && storedObject(object);
      })
    );
  }

  /** Let through on a frozen key too: it only takes bytes away. */
  abortUpload(key: string, uploadId: string): Promise<GateWrite<null>> {
    return this.alone(
      this.abandon(key, uploadId).pipe(
        Effect.andThen(this.forgetUpload(uploadId)),
        Effect.as(null)
      ),
      { evenFrozen: true }
    );
  }

  private transaction<A>(
    work: (txn: GateTransaction) => Effect.Effect<A, GateFailure>
  ) {
    return gateCall(() =>
      this.ctx.storage.transaction((txn) => runGate(work(txn)))
    );
  }

  /**
   * A put or a multipart part, beside any others: only a freeze waits for it.
   * One that throws may still land in R2, so deletion waits a day from its
   * start; that is kept as one `failedSince`, so retries that keep failing
   * don't grow the lease map.
   */
  private leased<A>(
    body: ReadableStream | null,
    write: Effect.Effect<A, GateFailure>
  ): Promise<GateWrite<A>> {
    const token = uuidUnsafe();
    const settle = (failed: boolean) =>
      this.transaction(
        Effect.fnUntraced(function* (txn: GateTransaction) {
          const { [token]: since, ...rest } =
            (yield* readGate(txn, "leases")) ?? {};
          if (Object.keys(rest).length > 0) {
            yield* gateCall(() => txn.put("leases", rest));
          } else {
            yield* gateCall(() => txn.delete("leases"));
          }
          if (failed && since !== undefined) {
            const previous = (yield* readGate(txn, "failedSince")) ?? 0;
            yield* gateCall(() =>
              txn.put("failedSince", Math.max(previous, since))
            );
          }
        })
      );
    return runGate(
      Effect.gen({ self: this }, function* () {
        const admitted = yield* this.transaction(
          Effect.fnUntraced(function* (txn: GateTransaction) {
            if (
              (yield* readGate(txn, "frozen")) ||
              (yield* readGate(txn, "active"))
            ) {
              return false;
            }
            const now = yield* Clock.currentTimeMillis;
            const leases = (yield* readGate(txn, "leases")) ?? {};
            yield* gateCall(() =>
              txn.put("leases", { ...leases, [token]: now })
            );
            return true;
          })
        );
        if (!admitted) {
          yield* cancel(body);
          return { blocked: true } as const;
        }
        const value = yield* write.pipe(
          Effect.onError(() => settle(true).pipe(Effect.ignore))
        );
        yield* settle(false);
        return { blocked: false, value } as const;
      })
    );
  }

  /** A multipart create, complete or abort: one runs at a time. */
  private alone<A>(
    write: Effect.Effect<A, GateFailure>,
    { evenFrozen = false } = {}
  ): Promise<GateWrite<A>> {
    const token = uuidUnsafe();
    return runGate(
      Effect.gen({ self: this }, function* () {
        const admitted = yield* this.transaction(
          Effect.fnUntraced(function* (txn: GateTransaction) {
            if (
              (!evenFrozen && (yield* readGate(txn, "frozen"))) ||
              (yield* readGate(txn, "active"))
            ) {
              return false;
            }
            const activeSince = yield* Clock.currentTimeMillis;
            yield* gateCall(() => txn.put({ active: token, activeSince }));
            return true;
          })
        );
        if (!admitted) {
          return { blocked: true } as const;
        }
        // One that throws keeps `active`: R2 may still finish it.
        const value = yield* write;
        yield* this.transaction(
          Effect.fnUntraced(function* (txn: GateTransaction) {
            if ((yield* readGate(txn, "active")) === token) {
              yield* gateCall(() => txn.delete(["active", "activeSince"]));
            }
          })
        );
        return { blocked: false, value } as const;
      })
    );
  }

  private abandon(key: string, uploadId: string) {
    return gateCall(() =>
      this.env.BUCKET.resumeMultipartUpload(key, uploadId).abort()
    ).pipe(
      Effect.catchIf(
        (error) => isMissingMultipartUpload(error.cause),
        () => Effect.void
      )
    );
  }
  private forgetUpload(uploadId: string) {
    const { storage } = this.ctx;
    return Effect.gen(function* () {
      if ((yield* readGate(storage, "uploadId")) === uploadId) {
        yield* gateCall(() => storage.delete(["uploadId", "uploadKey"]));
      }
    });
  }
  private freezeKey() {
    return Effect.gen({ self: this }, function* () {
      const storage = this.ctx.storage;
      const activeWrite = Effect.fnUntraced(function* (txn: GateTransaction) {
        if (!(yield* readGate(txn, "active"))) {
          return false;
        }
        const since = yield* readGate(txn, "activeSince");
        const now = yield* Clock.currentTimeMillis;
        if (since === undefined) {
          yield* gateCall(() => txn.put("activeSince", now));
          return true;
        }
        if (now - since < WRITE_LEASE_MS) {
          return true;
        }
        yield* gateCall(() => txn.delete(["active", "activeSince"]));
        return false;
      });
      const busy = yield* this.transaction(
        Effect.fnUntraced(function* (txn: GateTransaction) {
          yield* gateCall(() => txn.put("frozen", true));
          const writing = yield* activeWrite(txn);
          const leased = yield* openLeases(txn, yield* Clock.currentTimeMillis);
          return writing || leased;
        })
      );
      if (!busy) {
        const uploadId = yield* readGate(storage, "uploadId");
        const uploadKey = yield* readGate(storage, "uploadKey");
        if (uploadId && uploadKey) {
          yield* this.abandon(uploadKey, uploadId);
          yield* gateCall(() => storage.delete(["uploadId", "uploadKey"]));
        }
      }
      return !busy;
    });
  }

  /** The hand-built requests of a Worker from before the typed calls. */
  override fetch(request: Request): Promise<Response> {
    const key = request.headers.get("x-key") ?? "";
    const uploadId = request.headers.get("x-upload-id") ?? "";
    const { body } = request;
    const written = <A>(
      call: () => Promise<GateWrite<A>>,
      wired: (value: A) => unknown = (value) => value
    ) =>
      Effect.gen(function* () {
        const answer = yield* gateCall(call);
        return answer.blocked
          ? new Response("object_write_fenced_or_busy", { status: 409 })
          : new Response(yield* serialize(wired(answer.value)));
      });
    const objectOf = (object: GatePut) =>
      object && {
        ...object,
        metadataHeaders: Object.entries(object.metadataHeaders),
      };
    const answers: Record<string, () => Effect.Effect<Response, GateFailure>> =
      {
        abort: () =>
          written(
            () => this.abortUpload(key, uploadId),
            () => ({ ok: true })
          ),
        complete: () =>
          Effect.flatMap(
            gateCall(() => request.json<R2UploadedPart[]>()),
            (parts) =>
              written(() => this.completeUpload(key, uploadId, parts), objectOf)
          ),
        create: () =>
          Effect.flatMap(optionsOf<R2MultipartOptions>(request), (options) =>
            written(
              () => this.createUpload(key, options),
              (id) => ({ uploadId: id })
            )
          ),
        freeze: () =>
          Effect.map(
            gateCall(() => this.freeze()),
            (frozen) => Response.json({ frozen })
          ),
        part: () =>
          written(() =>
            this.uploadPart(
              key,
              uploadId,
              Number(request.headers.get("x-part")),
              body
            )
          ),
        put: () =>
          Effect.flatMap(optionsOf<R2PutOptions>(request), (options) =>
            written(() => this.put(key, body, options), objectOf)
          ),
        status: () =>
          Effect.map(
            gateCall(() => this.isFrozen()),
            (frozen) => Response.json({ frozen })
          ),
      };
    const answer = answers[new URL(request.url).pathname.slice(1)];
    return runGate(
      answer
        ? answer()
        : Effect.andThen(
            cancel(body),
            Effect.succeed(
              new Response("invalid_gate_operation", { status: 400 })
            )
          )
    );
  }
}
