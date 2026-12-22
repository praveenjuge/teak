import { setSystemTime, test } from "bun:test";
import { describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import {
  freezeObject,
  gatedBucket,
  gatedEnv,
  ObjectDeletionGate,
  objectIsFrozen,
  WRITE_LEASE_MS,
} from "./deletionGate";
import { failed, failureText } from "./test/effects";
import { FakeBucket, withObjectGates } from "./test/testsupport";

const fixture = (put: () => Promise<unknown> = () => Promise.resolve(null)) => {
  const values = new Map<string, unknown>();
  const aborted: string[] = [];
  // A Durable Object runs one storage transaction at a time.
  let previous = Promise.resolve();
  const storage = {
    get(key: string) {
      return Promise.resolve(values.get(key));
    },
    put(key: string | Record<string, unknown>, value?: unknown) {
      if (typeof key === "string") {
        values.set(key, value);
      } else {
        for (const [name, item] of Object.entries(key)) {
          values.set(name, item);
        }
      }
      return Promise.resolve();
    },
    delete(key: string | string[]) {
      for (const name of typeof key === "string" ? [key] : key) {
        values.delete(name);
      }
      return Promise.resolve();
    },
    transaction<T>(callback: (store: typeof storage) => Promise<T>) {
      const result = previous.then(() => callback(storage));
      previous = result.then(
        () => undefined,
        () => undefined
      );
      return result;
    },
  };
  const env = {
    BUCKET: {
      put,
      createMultipartUpload() {
        return Promise.resolve({ uploadId: "upload_1" });
      },
      resumeMultipartUpload(key: string, id: string) {
        return {
          abort() {
            aborted.push(`${key}/${id}`);
            return Promise.resolve();
          },
          complete: () => Promise.resolve(null),
          uploadPart() {
            return Promise.resolve({ partNumber: 1, etag: "part" });
          },
        };
      },
    },
  };
  const gate = new ObjectDeletionGate(
    { storage } as unknown as DurableObjectState,
    env as unknown as { BUCKET: R2Bucket }
  );
  const request = (op: string, body?: string) =>
    gate.fetch(
      new Request(`https://gate/${op}`, {
        method: "POST",
        headers: { "x-key": "users/exact/file", "x-upload-id": "upload_1" },
        body,
      })
    );
  return { values, aborted, gate, request, env };
};

describe("exact object deletion fence", () => {
  it.live("freeze permanently denies old and newly signed writes", () =>
    Effect.gen(function* () {
      const t = fixture();
      expect(
        yield* Effect.flatMap(
          Effect.promise(() => t.request("freeze")),
          (response) => Effect.promise(() => response.json())
        )
      ).toEqual({ frozen: true });
      expect(
        (yield* Effect.promise(() => t.request("put", "private data"))).status
      ).toBe(409);
      expect((yield* Effect.promise(() => t.request("create"))).status).toBe(
        409
      );
      expect(
        yield* Effect.flatMap(
          Effect.promise(() => t.request("freeze")),
          (response) => Effect.promise(() => response.json())
        )
      ).toEqual({ frozen: true });
    })
  );
  it.live(
    "an admitted physical write must settle before deletion is acknowledged",
    () =>
      Effect.gen(function* () {
        let finish: (() => void) | undefined;
        const t = fixture(
          () =>
            new Promise((resolve) => {
              finish = () => resolve(null);
            })
        );
        const write = t.request("put", "in flight");
        while (finish === undefined) {
          yield* Effect.promise(() => Promise.resolve());
        }
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: false });
        expect(
          (yield* Effect.promise(() => t.request("put", "later"))).status
        ).toBe(409);
        finish();
        yield* Effect.promise(() => write);
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: true });
        expect(t.values.has("active")).toBe(false);
      })
  );
  it.live("ambiguous R2 failures cannot certify deletion", () =>
    Effect.gen(function* () {
      const t = fixture(() => Promise.reject(new Error("R2 unavailable")));
      expect(
        yield* failureText(Effect.promise(() => t.request("put", "data")))
      ).toContain("R2 unavailable");
      expect(
        yield* Effect.flatMap(
          Effect.promise(() => t.request("freeze")),
          (response) => Effect.promise(() => response.json())
        )
      ).toEqual({ frozen: false });
      expect(t.values.has("leases")).toBe(false);
      expect(t.values.has("failedSince")).toBe(true);
      expect(
        (yield* Effect.promise(() => t.request("put", "retry"))).status
      ).toBe(409);
    })
  );
  it.live(
    "failed writes that keep failing hold one record, not a lease each",
    () =>
      Effect.gen(function* () {
        const t = fixture(() => Promise.reject(new Error("client went away")));
        for (let attempt = 0; attempt < 50; attempt += 1) {
          expect(
            yield* failureText(
              Effect.promise(() => t.request("put", "cut off"))
            )
          ).toContain("client went away");
        }
        expect(t.values.has("leases")).toBe(false);
        expect(typeof t.values.get("failedSince")).toBe("number");
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: false });
      })
  );
  it.live(
    "a failed put lets its retry through, and still keeps deletion uncertified for a day",
    () =>
      Effect.gen(function* () {
        const start = Date.now();
        setSystemTime(new Date(start));
        return yield* Effect.gen(function* () {
          let attempts = 0;
          const t = fixture(() => {
            attempts += 1;
            return attempts === 1
              ? Promise.reject(new Error("client went away"))
              : Promise.resolve(null);
          });
          expect(
            yield* failureText(
              Effect.promise(() => t.request("put", "cut off"))
            )
          ).toContain("client went away");
          expect(
            (yield* Effect.promise(() => t.request("put", "retry"))).status
          ).toBe(200);
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: false,
          });
          setSystemTime(new Date(start + WRITE_LEASE_MS));
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: true,
          });
          expect(t.values.has("leases")).toBe(false);
          expect(t.values.has("failedSince")).toBe(false);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              setSystemTime();
            })
          )
        );
      })
  );
  it.live("an unknown operation is refused without holding the key busy", () =>
    Effect.gen(function* () {
      const t = fixture();
      expect((yield* Effect.promise(() => t.request("rename"))).status).toBe(
        400
      );
      expect(
        yield* Effect.flatMap(
          Effect.promise(() => t.request("freeze")),
          (response) => Effect.promise(() => response.json())
        )
      ).toEqual({ frozen: true });
    })
  );
  test.each(["create", "complete", "part"])(
    "ambiguous multipart %s cannot certify deletion",
    (operation) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const t = fixture();
          const failure = () => Promise.reject(new Error("R2 outcome unknown"));
          if (operation === "create") {
            t.env.BUCKET.createMultipartUpload = failure;
          } else {
            t.env.BUCKET.resumeMultipartUpload = () => ({
              abort: () => Promise.resolve(),
              complete: failure,
              uploadPart: failure,
            });
          }
          expect(
            yield* failureText(
              Effect.promise(() =>
                t.request(operation, operation === "create" ? undefined : "[]")
              )
            )
          ).toContain("R2 outcome unknown");
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: false,
          });
          expect(
            (yield* Effect.promise(() => t.request("put", "late retry"))).status
          ).toBe(409);
        })
      )
  );
  it.live(
    "parts of one upload go up side by side, and freeze waits for every one",
    () =>
      Effect.gen(function* () {
        const t = fixture();
        const pending: Array<() => void> = [];
        t.env.BUCKET.resumeMultipartUpload = () => ({
          abort: () => Promise.resolve(),
          complete: () => Promise.resolve(null),
          uploadPart: () =>
            new Promise((resolve) => {
              pending.push(() => resolve({ partNumber: 1, etag: "part" }));
            }),
        });
        const first = t.request("part", "one");
        const second = t.request("part", "two");
        for (let turn = 0; turn < 1000 && pending.length < 2; turn += 1) {
          yield* Effect.promise(() => Promise.resolve());
        }
        expect(pending).toHaveLength(2);
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: false });
        for (const finish of pending) {
          finish();
        }
        expect((yield* Effect.promise(() => first)).status).toBe(200);
        expect((yield* Effect.promise(() => second)).status).toBe(200);
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: true });
      })
  );
  it.live(
    "a failed part keeps deletion uncertified for a day, but its retry and the completion go through",
    () =>
      Effect.gen(function* () {
        const start = Date.now();
        setSystemTime(new Date(start));
        yield* Effect.gen(function* () {
          const t = fixture();
          const resume = t.env.BUCKET.resumeMultipartUpload;
          t.env.BUCKET.resumeMultipartUpload = (key, id) => ({
            ...resume(key, id),
            uploadPart: () => Promise.reject(new Error("client went away")),
          });
          expect(
            yield* failureText(
              Effect.promise(() => t.request("part", "cut off"))
            )
          ).toContain("client went away");
          t.env.BUCKET.resumeMultipartUpload = resume;
          expect(
            (yield* Effect.promise(() => t.request("part", "retry"))).status
          ).toBe(200);
          expect(
            (yield* Effect.promise(() => t.request("complete", "[]"))).status
          ).toBe(200);
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: false,
          });
          setSystemTime(new Date(start + WRITE_LEASE_MS));
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: true,
          });
          expect(t.values.has("leases")).toBe(false);
          expect(t.values.has("failedSince")).toBe(false);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              setSystemTime();
            })
          )
        );
      })
  );
  it.live(
    "multipart creation is idempotent and freeze aborts the captured upload",
    () =>
      Effect.gen(function* () {
        const t = fixture();
        expect((yield* Effect.promise(() => t.request("create"))).status).toBe(
          200
        );
        expect(t.values.get("uploadId")).toBe("upload_1");
        expect((yield* Effect.promise(() => t.request("create"))).status).toBe(
          200
        );
        expect(t.values.get("uploadId")).toBe("upload_1");
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: true });
        expect(t.aborted).toEqual(["users/exact/file/upload_1"]);
        expect(
          (yield* Effect.promise(() => t.request("part", "bytes"))).status
        ).toBe(409);
        expect(
          (yield* Effect.promise(() => t.request("complete", "[]"))).status
        ).toBe(409);
      })
  );
  it.live("persisted unfinished operations stay denied after a restart", () =>
    Effect.gen(function* () {
      const t = fixture();
      t.values.set("active", "crashed-operation");
      expect(
        yield* Effect.flatMap(
          Effect.promise(() => t.request("freeze")),
          (response) => Effect.promise(() => response.json())
        )
      ).toEqual({ frozen: false });
      expect(
        (yield* Effect.promise(() => t.request("put", "data"))).status
      ).toBe(409);
    })
  );
  it.live(
    "a failed write blocks freezing for a day, then the key can be deleted",
    () =>
      Effect.gen(function* () {
        const start = Date.now();
        // The lease starts when the write does; a clock tick in between would
        // leave it a millisecond short of expiring at start + WRITE_LEASE_MS.
        setSystemTime(new Date(start));
        yield* Effect.gen(function* () {
          const t = fixture(() => Promise.reject(new Error("R2 unavailable")));
          expect(
            yield* failureText(Effect.promise(() => t.request("put", "data")))
          ).toContain("R2 unavailable");

          setSystemTime(new Date(start + WRITE_LEASE_MS - 1));
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: false,
          });
          setSystemTime(new Date(start + WRITE_LEASE_MS));
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: true,
          });
          expect(t.values.has("active")).toBe(false);
          expect(
            (yield* Effect.promise(() => t.request("put", "late"))).status
          ).toBe(409);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              setSystemTime();
            })
          )
        );
      })
  );
  it.live(
    "a lease from before leases kept their start expires a day after a freeze first sees it",
    () =>
      Effect.gen(function* () {
        const start = Date.now();
        setSystemTime(new Date(start));
        yield* Effect.gen(function* () {
          const t = fixture();
          t.values.set("active", "crashed-operation");
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: false,
          });
          setSystemTime(new Date(start + WRITE_LEASE_MS - 1));
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: false,
          });
          setSystemTime(new Date(start + WRITE_LEASE_MS));
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: true,
          });
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              setSystemTime();
            })
          )
        );
      })
  );
  it.live(
    "aborting through the gate clears the captured upload before freeze",
    () =>
      Effect.gen(function* () {
        const t = fixture();
        yield* Effect.promise(() => t.request("create"));
        yield* Effect.promise(() => t.request("abort"));
        expect(t.values.has("uploadId")).toBe(false);
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: true });
        expect(t.aborted).toEqual(["users/exact/file/upload_1"]);
      })
  );
  it.live(
    "failed conditional puts return null without substituting an existing object",
    () =>
      Effect.gen(function* () {
        const raw = new FakeBucket();
        raw.objects.set("users/exact/file", { bytes: new Uint8Array([1]) });
        raw.put = () => Promise.resolve(null) as never;
        const env = withObjectGates({ BUCKET: raw as unknown as R2Bucket });
        expect(
          yield* Effect.promise(() =>
            gatedBucket(env).put("users/exact/file", "new", {
              onlyIf: { etagMatches: "old" },
            })
          )
        ).toBeNull();
        expect(raw.storedBytes("users/exact/file")).toEqual(
          new Uint8Array([1])
        );
        expect(
          yield* Effect.promise(() => freezeObject(env, "users/exact/file"))
        ).toBe(true);
      })
  );
  it.live(
    "multipart completion returns its committed object without a HEAD race",
    () =>
      Effect.gen(function* () {
        const raw = new FakeBucket();
        const env = withObjectGates({ BUCKET: raw as unknown as R2Bucket });
        const upload = yield* Effect.promise(() =>
          gatedBucket(env).createMultipartUpload("users/exact/file")
        );
        const part = yield* Effect.promise(() =>
          upload.uploadPart(1, "content")
        );
        raw.head = () => {
          throw new Error("must not HEAD after completion");
        };
        const object = yield* Effect.promise(() => upload.complete([part]));
        expect(object.key).toBe("users/exact/file");
        expect(object.size).toBe(7);
        expect(raw.storedBytes(object.key)).toEqual(
          new TextEncoder().encode("content")
        );
        expect(yield* Effect.promise(() => freezeObject(env, object.key))).toBe(
          true
        );
      })
  );
  test.each(["freeze", "abort"])(
    "%s accepts an already-absent captured multipart upload",
    (operation) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const t = fixture();
          yield* Effect.promise(() => t.request("create"));
          t.env.BUCKET.resumeMultipartUpload = () => {
            throw new Error("R2: NoSuchUpload (10024)");
          };
          expect(
            (yield* Effect.promise(() => t.request(operation))).status
          ).toBe(200);
          expect(t.values.has("uploadId")).toBe(false);
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: true,
          });
        })
      )
  );
  it.live("transient multipart abort failure retains cleanup evidence", () =>
    Effect.gen(function* () {
      const t = fixture();
      yield* Effect.promise(() => t.request("create"));
      t.env.BUCKET.resumeMultipartUpload = () => {
        throw new Error("R2: ServiceUnavailable (10043)");
      };
      expect(
        yield* failureText(Effect.promise(() => t.request("abort")))
      ).toContain("ServiceUnavailable");
      expect(t.values.get("uploadId")).toBe("upload_1");
      expect(
        yield* Effect.flatMap(
          Effect.promise(() => t.request("freeze")),
          (response) => Effect.promise(() => response.json())
        )
      ).toEqual({ frozen: false });
    })
  );
  it.live(
    "repeated abort and freeze remain idempotent after provider abortion",
    () =>
      Effect.gen(function* () {
        const t = fixture();
        yield* Effect.promise(() => t.request("create"));
        yield* Effect.promise(() => t.request("abort"));
        t.env.BUCKET.resumeMultipartUpload = () => {
          throw new Error("R2: NoSuchUpload (10024)");
        };
        expect((yield* Effect.promise(() => t.request("abort"))).status).toBe(
          200
        );
        expect(t.values.has("active")).toBe(false);
        expect(t.values.has("uploadId")).toBe(false);
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: true });
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: true });
      })
  );
  it.live(
    "transient freeze abortion retains upload evidence and can retry cleanup",
    () =>
      Effect.gen(function* () {
        const t = fixture();
        yield* Effect.promise(() => t.request("create"));
        const resume = t.env.BUCKET.resumeMultipartUpload;
        t.env.BUCKET.resumeMultipartUpload = () => {
          throw new Error("R2: ServiceUnavailable (10043)");
        };
        expect(
          yield* failureText(Effect.promise(() => t.request("freeze")))
        ).toContain("ServiceUnavailable");
        expect(t.values.get("uploadId")).toBe("upload_1");
        expect(t.values.get("uploadKey")).toBe("users/exact/file");
        expect(t.values.get("frozen")).toBe(true);
        expect(
          (yield* Effect.promise(() => t.request("complete", "[]"))).status
        ).toBe(409);
        t.env.BUCKET.resumeMultipartUpload = resume;
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: true });
        expect(t.values.has("uploadId")).toBe(false);
        expect(t.aborted).toEqual(["users/exact/file/upload_1"]);
      })
  );
  test.each(["NoSuchUploadMaybe", "100240"])(
    "lookalike absence error %s retains pending deletion evidence",
    (message) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const t = fixture();
          yield* Effect.promise(() => t.request("create"));
          t.env.BUCKET.resumeMultipartUpload = () => {
            throw new Error(message);
          };
          expect(
            yield* failureText(Effect.promise(() => t.request("abort")))
          ).toContain(message);
          expect(t.values.get("uploadId")).toBe("upload_1");
          expect(t.values.get("uploadKey")).toBe("users/exact/file");
          expect(t.values.has("active")).toBe(true);
          expect(
            yield* Effect.flatMap(
              Effect.promise(() => t.request("freeze")),
              (response) => Effect.promise(() => response.json())
            )
          ).toEqual({
            frozen: false,
          });
        })
      )
  );
  it.live(
    "unstructured thrown absence text retains pending deletion evidence",
    () =>
      Effect.gen(function* () {
        const t = fixture();
        yield* Effect.promise(() => t.request("create"));
        const resume = t.env.BUCKET.resumeMultipartUpload;
        t.env.BUCKET.resumeMultipartUpload = (key, uploadId) => ({
          ...resume(key, uploadId),
          abort: () => Promise.reject("NoSuchUpload (10024)"),
        });
        expect(yield* failed(Effect.promise(() => t.request("abort")))).toBe(
          "NoSuchUpload (10024)"
        );
        expect(t.values.get("uploadId")).toBe("upload_1");
        expect(
          yield* Effect.flatMap(
            Effect.promise(() => t.request("freeze")),
            (response) => Effect.promise(() => response.json())
          )
        ).toEqual({ frozen: false });
      })
  );
  it.live("absent binding refuses unfenced storage access", () =>
    Effect.gen(function* () {
      const bucket = {} as R2Bucket;
      expect(() => gatedBucket({ BUCKET: bucket })).toThrow(
        "object_gate_not_configured"
      );
      expect(
        yield* failureText(
          Effect.promise(() =>
            freezeObject({ BUCKET: bucket }, "users/exact/file")
          )
        )
      ).toContain("not_configured");
    })
  );
});

it.live(
  "rejected frozen writes cancel their request stream before responding",
  () =>
    Effect.gen(function* () {
      const t = fixture();
      yield* Effect.promise(() => t.request("freeze"));
      let cancelled = false;
      const body = new ReadableStream({
        cancel() {
          cancelled = true;
        },
      });
      const response = yield* Effect.promise(() =>
        t.gate.fetch(
          new Request("https://gate/put", {
            method: "POST",
            headers: { "x-key": "users/exact/file" },
            body,
          })
        )
      );
      expect(response.status).toBe(409);
      expect(cancelled).toBe(true);
      expect(t.values.has("active")).toBe(false);
    })
);

describe("gate calls while Cloudflare restarts the object", () => {
  const platformError = (
    message: string,
    flags: { overloaded?: boolean; retryable?: boolean }
  ) => Object.assign(new Error(message), flags);
  const flakyGates = (failures: number, error: Error) => {
    let calls = 0;
    const namespace = {
      idFromName: (key: string) => key,
      get: () => ({
        fetch: () => {
          calls += 1;
          return calls <= failures
            ? Promise.reject(error)
            : Promise.resolve(Response.json({ frozen: true }));
        },
      }),
    };
    return {
      env: {
        BUCKET: {} as R2Bucket,
        OBJECT_GATES: namespace as unknown as DurableObjectNamespace,
      },
      calls: () => calls,
    };
  };
  const restarted = platformError(
    "Connection closed: this Durable Object instance is no longer active. Reconnect or retry the request.",
    { retryable: true }
  );

  it.live(
    "the status check and freeze retry a retryable failure with a new stub",
    () =>
      Effect.gen(function* () {
        const status = flakyGates(2, restarted);
        expect(
          yield* Effect.promise(() =>
            objectIsFrozen(status.env, "users/a/file")
          )
        ).toBe(true);
        expect(status.calls()).toBe(3);
        const freeze = flakyGates(1, restarted);
        expect(
          yield* Effect.promise(() => freezeObject(freeze.env, "users/a/file"))
        ).toBe(true);
        expect(freeze.calls()).toBe(2);
      })
  );

  it.live("they give up after three attempts", () =>
    Effect.gen(function* () {
      const gates = flakyGates(3, restarted);
      expect(
        yield* failed(
          Effect.promise(() => objectIsFrozen(gates.env, "users/a/file"))
        )
      ).toBe(restarted);
      expect(gates.calls()).toBe(3);
    })
  );

  it.live("an overloaded or non-retryable failure is not retried", () =>
    Effect.gen(function* () {
      for (const error of [
        platformError(
          "Durable Object is overloaded. Too many requests queued.",
          {
            overloaded: true,
            retryable: true,
          }
        ),
        new Error("object_gate_bug"),
      ]) {
        const gates = flakyGates(1, error);
        expect(
          yield* failed(
            Effect.promise(() => objectIsFrozen(gates.env, "users/a/file"))
          )
        ).toBe(error);
        expect(gates.calls()).toBe(1);
      }
    })
  );
});

describe("gatedEnv", () => {
  it.live("gates an env's bucket once, however often it is called", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      const env = withObjectGates({ BUCKET: bucket as unknown as R2Bucket });
      const gated = gatedEnv(env);
      expect(gated.BUCKET).not.toBe(env.BUCKET);
      expect(gatedEnv(gated)).toBe(gated);

      expect(
        yield* Effect.promise(() => freezeObject(env, "users/u1/a.txt"))
      ).toBe(true);
      expect(
        yield* failureText(
          Effect.promise(() => gated.BUCKET.put("users/u1/a.txt", "late"))
        )
      ).toContain("Object writes are blocked");
      expect(bucket.objects.has("users/u1/a.txt")).toBe(false);
    })
  );
});

describe("read retries", () => {
  it.live("retry a transient R2 read whether or not the gate is bound", () =>
    Effect.gen(function* () {
      const bucket = new FakeBucket();
      bucket.objects.set("k", { bytes: new Uint8Array([1]) });
      const get = bucket.get.bind(bucket);
      let calls = 0;
      bucket.get = ((...args: Parameters<FakeBucket["get"]>) => {
        calls += 1;
        if (calls === 1) {
          throw new Error("get: We encountered an internal error. (10001)");
        }
        return get(...args);
      }) as FakeBucket["get"];

      const env = gatedEnv({ BUCKET: bucket as unknown as R2Bucket });

      expect(yield* Effect.promise(() => env.BUCKET.get("k"))).not.toBeNull();
      expect(calls).toBe(2);
    })
  );
});
