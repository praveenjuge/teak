import { InvalidOpInput } from "./opFailure";
import { withRetries } from "./retry";
import { uuidUnsafe } from "./services/crypto";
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
const encode = (value: unknown): WireValue => {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (value instanceof Date) {
    return ["date", value.toISOString()];
  }
  if (value instanceof Headers) {
    return ["headers", [...value.entries()]];
  }
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    const bytes =
      value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return ["buffer", [...bytes]];
  }
  if (Array.isArray(value)) {
    return ["array", value.map((item) => encode(item ?? null))];
  }
  if (
    typeof value === "object" &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  ) {
    return [
      "object",
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, encode(item)]),
    ];
  }
  throw new Error("unsupported_object_gate_wire_value");
};
const decode = (value: WireValue): unknown => {
  if (!Array.isArray(value)) {
    return value;
  }
  switch (value[0]) {
    case "date":
      return new Date(value[1]);
    case "headers":
      return new Headers(value[1]);
    case "buffer":
      return Uint8Array.from(value[1]).buffer;
    case "array":
      return value[1].map(decode);
    case "object":
      return Object.fromEntries(
        value[1].map(([key, item]) => [key, decode(item)])
      );
    default:
      throw new InvalidOpInput("invalid_object_gate_wire_value");
  }
};
const serialize = (value: unknown): string => JSON.stringify(encode(value));
const deserialize = <T>(value: string): T => decode(JSON.parse(value)) as T;
const objectResponse = (object: R2Object | null): Response => {
  if (!object) {
    return new Response("null", {
      headers: { "content-type": "application/json" },
    });
  }
  const headers = new Headers();
  object.writeHttpMetadata?.(headers);
  return new Response(
    serialize({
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
};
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
  /** When the latest failed put or part started: one value, not a lease each. */
  failedSince: number;
  frozen: true;
  leases: Record<string, number>;
  uploadId: string;
  uploadKey: string;
}

type GateStorage = Pick<DurableObjectTransaction, "get">;
type GateTransaction = Pick<DurableObjectTransaction, "delete" | "get" | "put">;

const readGate = <K extends keyof GateState>(
  storage: GateStorage,
  key: K
): Promise<GateState[K] | undefined> => storage.get<GateState[K]>(key);

/** The put and part leases still in flight: a day-old one has settled. */
const openLeases = async (
  txn: GateTransaction,
  now: number
): Promise<boolean> => {
  const failedSince = await readGate(txn, "failedSince");
  const failedRecently =
    failedSince !== undefined && now - failedSince < WRITE_LEASE_MS;
  if (failedSince !== undefined && !failedRecently) {
    await txn.delete("failedSince");
  }
  const leases = await readGate(txn, "leases");
  if (!leases) {
    return failedRecently;
  }
  const open = Object.entries(leases).filter(
    ([, since]) => now - since < WRITE_LEASE_MS
  );
  if (open.length === 0) {
    await txn.delete("leases");
    return failedRecently;
  }
  if (open.length !== Object.keys(leases).length) {
    await txn.put("leases", Object.fromEntries(open));
  }
  return true;
};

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
    this.state = state;
    this.env = env;
  }
  private async abortUpload(key: string, uploadId: string): Promise<void> {
    try {
      await this.env.BUCKET.resumeMultipartUpload(key, uploadId).abort();
    } catch (error) {
      if (!isMissingMultipartUpload(error)) {
        throw error;
      }
    }
  }
  private async forgetUpload(uploadId: string): Promise<void> {
    if ((await readGate(this.state.storage, "uploadId")) === uploadId) {
      await this.state.storage.delete(["uploadId", "uploadKey"]);
    }
  }
  private async freeze(): Promise<Response> {
    const storage = this.state.storage;
    const activeWrite = async (txn: GateTransaction): Promise<boolean> => {
      if (!(await readGate(txn, "active"))) {
        return false;
      }
      const since = await readGate(txn, "activeSince");
      if (since === undefined) {
        await txn.put("activeSince", Date.now());
        return true;
      }
      if (Date.now() - since < WRITE_LEASE_MS) {
        return true;
      }
      await txn.delete(["active", "activeSince"]);
      return false;
    };
    const busy = await storage.transaction(async (txn) => {
      await txn.put("frozen", true);
      const writing = await activeWrite(txn);
      const leased = await openLeases(txn, Date.now());
      return writing || leased;
    });
    if (!busy) {
      const uploadId = await readGate(storage, "uploadId");
      const uploadKey = await readGate(storage, "uploadKey");
      if (uploadId && uploadKey) {
        await this.abortUpload(uploadKey, uploadId);
        await storage.delete(["uploadId", "uploadKey"]);
      }
    }
    return Response.json({ frozen: !busy });
  }
  private readonly writes: Record<
    GateWrite,
    (key: string, request: Request) => Promise<Response>
  > = {
    put: async (key, request) => {
      const options = deserialize<R2PutOptions>(
        request.headers.get("x-options") ?? serialize({})
      );
      return objectResponse(
        await this.env.BUCKET.put(key, request.body, options)
      );
    },
    create: async (key, request) => {
      const options = deserialize<R2MultipartOptions>(
        request.headers.get("x-options") ?? serialize({})
      );
      const previous = await readGate(this.state.storage, "uploadId");
      if (previous) {
        return new Response(serialize({ uploadId: previous }));
      }
      const upload = await this.env.BUCKET.createMultipartUpload(key, options);
      await this.state.storage.put({
        uploadId: upload.uploadId,
        uploadKey: key,
      });
      return new Response(serialize({ uploadId: upload.uploadId }));
    },
    part: async (key, request) => {
      const part = await this.env.BUCKET.resumeMultipartUpload(
        key,
        request.headers.get("x-upload-id") ?? ""
      ).uploadPart(
        Number(request.headers.get("x-part")),
        request.body ?? new Uint8Array()
      );
      return new Response(
        serialize({ partNumber: part.partNumber, etag: part.etag })
      );
    },
    complete: async (key, request) => {
      const uploadId = request.headers.get("x-upload-id") ?? "";
      const object = await this.env.BUCKET.resumeMultipartUpload(
        key,
        uploadId
      ).complete((await request.json()) as R2UploadedPart[]);
      await this.forgetUpload(uploadId);
      return objectResponse(object);
    },
    abort: async (key, request) => {
      const uploadId = request.headers.get("x-upload-id") ?? "";
      await this.abortUpload(key, uploadId);
      await this.forgetUpload(uploadId);
      return new Response(serialize({ ok: true }));
    },
  };
  async fetch(request: Request): Promise<Response> {
    const op = new URL(request.url).pathname.slice(1);
    if (op === "status") {
      return Response.json({
        frozen: (await readGate(this.state.storage, "frozen")) === true,
      });
    }
    if (op === "freeze") {
      return await this.freeze();
    }
    const key = request.headers.get("x-key");
    if (!key) {
      return new Response("missing_key", { status: 400 });
    }
    if (!isGateWrite(op)) {
      await request.body?.cancel();
      return new Response("invalid_gate_operation", { status: 400 });
    }
    const token = uuidUnsafe();
    const admitted = await this.state.storage.transaction(async (txn) => {
      if (
        (op !== "abort" && (await readGate(txn, "frozen"))) ||
        (await readGate(txn, "active"))
      ) {
        return false;
      }
      const now = Date.now();
      if (isLeasedWrite(op)) {
        const leases = (await readGate(txn, "leases")) ?? {};
        await txn.put("leases", { ...leases, [token]: now });
        return true;
      }
      await txn.put({ active: token, activeSince: now });
      return true;
    });
    if (!admitted) {
      await request.body?.cancel();
      return new Response("object_write_fenced_or_busy", { status: 409 });
    }
    // A put or part that throws may still land in R2, so deletion waits a
    // day from its start; that is kept as one `failedSince`, so retries that
    // keep failing don't grow the lease map.
    const settle = (failed: boolean) =>
      this.state.storage.transaction(async (txn) => {
        const { [token]: since, ...rest } =
          (await readGate(txn, "leases")) ?? {};
        await (Object.keys(rest).length > 0
          ? txn.put("leases", rest)
          : txn.delete("leases"));
        if (failed && since !== undefined) {
          const previous = (await readGate(txn, "failedSince")) ?? 0;
          await txn.put("failedSince", Math.max(previous, since));
        }
      });
    let response: Response;
    try {
      response = await this.writes[op](key, request);
    } catch (error) {
      if (isLeasedWrite(op)) {
        // Unrecorded, the lease itself stays and holds deletion off instead.
        await settle(true).catch(() => undefined);
      }
      throw error;
    }
    if (isLeasedWrite(op)) {
      await settle(false);
      return response;
    }
    await this.state.storage.transaction(async (txn) => {
      if ((await readGate(txn, "active")) === token) {
        await txn.delete(["active", "activeSince"]);
      }
    });
    return response;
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

async function idempotentGateFetch(
  gates: DurableObjectNamespace,
  key: string,
  path: "freeze" | "status",
  init?: RequestInit
): Promise<Response> {
  return await withRetries(
    () =>
      gates
        .get(gates.idFromName(key))
        .fetch(`https://object-gate/${path}`, init),
    {
      attempts: GATE_ATTEMPTS,
      delayMs: (attempt) => GATE_RETRY_DELAY_MS * attempt,
      isRetryable: isRetryableGateError,
    }
  );
}

export async function freezeObject(
  env: DeletionGateEnv,
  key: string
): Promise<boolean> {
  if (!env.OBJECT_GATES) {
    throw new Error("object_gate_not_configured");
  }
  const response = await idempotentGateFetch(env.OBJECT_GATES, key, "freeze", {
    method: "POST",
  });
  if (!response.ok) {
    throw new Error("object_gate_unavailable");
  }
  return ((await response.json()) as { frozen: boolean }).frozen === true;
}

const gatedBuckets = new WeakSet<R2Bucket>();

/**
 * The env every request, run, queue batch and cron runs with: reads retried
 * on R2's transient errors and writes fenced by the deletion gate. The
 * Worker's entry points (`index.ts`, `workflows/entrypoints.ts`) gate it
 * once, so no caller wraps the bucket itself; gating it again changes
 * nothing. Without OBJECT_GATES (some tests) writes go unfenced.
 */
export const gatedEnv = <Env extends DeletionGateEnv>(env: Env): Env => {
  // The Workflows engine tests run without a bucket.
  if (!env.BUCKET || gatedBuckets.has(env.BUCKET)) {
    return env;
  }
  const reads = retryingReads(env.BUCKET);
  const bucket = env.OBJECT_GATES
    ? gatedBucket({ ...env, BUCKET: reads })
    : reads;
  gatedBuckets.add(bucket);
  return { ...env, BUCKET: bucket };
};

// Rollout must provision OBJECT_GATES and drain unfenced historical writers
// before account deletion is enabled; code cannot check the drain.
export function gatedBucket(env: DeletionGateEnv): R2Bucket {
  if (!env.OBJECT_GATES) {
    throw new Error("object_gate_not_configured");
  }
  const raw = env.BUCKET;
  const gates = env.OBJECT_GATES;
  async function write(
    key: string,
    op: GateWrite,
    body?: BodyInit | null,
    headers: Record<string, string> = {}
  ) {
    const response = await gates
      .get(gates.idFromName(key))
      .fetch(`https://object-gate/${op}`, {
        method: "POST",
        body,
        headers: { "x-key": key, ...headers },
      });
    if (response.status === 409) {
      await response.body?.cancel();
      throw new ObjectWriteBlockedError();
    }
    if (!response.ok) {
      throw new Error(`object_gate_write_${response.status}`);
    }
    return deserialize<unknown>(await response.text());
  }
  const multipart = (key: string, uploadId: string): R2MultipartUpload => ({
    key,
    uploadId,
    uploadPart: async (number, body) =>
      (await write(key, "part", body as BodyInit, {
        "x-upload-id": uploadId,
        "x-part": String(number),
      })) as R2UploadedPart,
    complete: async (parts) => {
      const object = restoreObject(
        await write(key, "complete", JSON.stringify(parts), {
          "x-upload-id": uploadId,
        })
      );
      if (!object) {
        throw new Error("completed_object_missing");
      }
      return object;
    },
    abort: async () => {
      await write(key, "abort", null, { "x-upload-id": uploadId });
    },
  });
  return new Proxy(raw, {
    get(target, property) {
      if (property === "put") {
        return async (
          key: string,
          body: BodyInit | null,
          options: R2PutOptions = {}
        ) =>
          restoreObject(
            await write(key, "put", body, { "x-options": serialize(options) })
          );
      }
      if (property === "createMultipartUpload") {
        return async (key: string, options: R2MultipartOptions = {}) => {
          const result = (await write(key, "create", null, {
            "x-options": serialize(options),
          })) as { uploadId: string };
          return multipart(key, result.uploadId);
        };
      }
      if (property === "resumeMultipartUpload") {
        return multipart;
      }
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export async function objectIsFrozen(
  env: DeletionGateEnv,
  key: string
): Promise<boolean> {
  if (!env.OBJECT_GATES) {
    throw new Error("object_gate_not_configured");
  }
  const response = await idempotentGateFetch(env.OBJECT_GATES, key, "status");
  if (!response.ok) {
    throw new Error("object_gate_unavailable");
  }
  return ((await response.json()) as { frozen: boolean }).frozen === true;
}
