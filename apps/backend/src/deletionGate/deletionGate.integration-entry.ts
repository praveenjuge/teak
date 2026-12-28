import { WorkerEntrypoint } from "cloudflare:workers";
import { Effect } from "effect";
import { tryCall } from "../boundary/call";
import {
  freezeObject,
  gatedBucket,
  type ObjectGates,
  objectIsFrozen,
} from "./deletionGate";
import { errorMessage } from "../errors";

export { ObjectDeletionGate } from "./objectDeletionGate";

// A Worker with only the gate and a bucket, for deletionGate.engine.test.ts,
// which calls `run` with an action and the object's key.

interface GateTestEnv {
  BUCKET: R2Bucket;
  OBJECT_GATES: ObjectGates;
}

const MIB = 1024 * 1024;

const call = <A>(run: () => Promise<A>) =>
  tryCall({ try: run, catch: (cause) => ({ message: errorMessage(cause) }) });

const described = (object: R2Object | null) => {
  if (!object) {
    return null;
  }
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  return {
    contentType: headers.get("content-type"),
    customMetadata: object.customMetadata ?? {},
    key: object.key,
    md5: object.checksums.toJSON().md5,
    size: object.size,
    uploaded: object.uploaded instanceof Date,
  };
};

/** A request's body stream, as an upload arrives. */
const uploaded = (size: number) =>
  new Request("https://files.test", {
    body: new Uint8Array(size),
    headers: { "content-type": "image/png" },
    method: "PUT",
  });

const actions = {
  freeze: (env: GateTestEnv, key: string) => call(() => freezeObject(env, key)),
  isFrozen: (env: GateTestEnv, key: string) =>
    call(() => objectIsFrozen(env, key)),
  head: (env: GateTestEnv, key: string) =>
    Effect.map(
      call(() => env.BUCKET.head(key)),
      described
    ),
  putStream: (env: GateTestEnv, key: string) => {
    const { body, headers } = uploaded(40 * MIB);
    return Effect.map(
      call(() =>
        gatedBucket(env).put(key, body, {
          customMetadata: { source: "test" },
          httpMetadata: headers,
        })
      ),
      described
    );
  },
  /** More bytes than RPC sends in one value (32 MiB). */
  putBytes: (env: GateTestEnv, key: string) =>
    Effect.map(
      call(() => gatedBucket(env).put(key, new Uint8Array(40 * MIB))),
      described
    ),
  putBlob: (env: GateTestEnv, key: string) =>
    Effect.map(
      call(() => gatedBucket(env).put(key, new Blob(["blob"]))),
      described
    ),
  putText: (env: GateTestEnv, key: string) =>
    Effect.map(
      call(() => gatedBucket(env).put(key, "text")),
      described
    ),
  putIfOther: (env: GateTestEnv, key: string) =>
    Effect.map(
      call(() =>
        gatedBucket(env).put(key, "new", { onlyIf: { etagMatches: "other" } })
      ),
      described
    ),
  multipart: (env: GateTestEnv, key: string) =>
    Effect.gen(function* () {
      const bucket = gatedBucket(env);
      const { uploadId } = yield* call(() =>
        bucket.createMultipartUpload(key, {
          httpMetadata: { contentType: "video/mp4" },
        })
      );
      const upload = bucket.resumeMultipartUpload(key, uploadId);
      const parts = yield* Effect.all(
        [
          call(() =>
            upload.uploadPart(1, uploaded(6 * MIB).body as ReadableStream)
          ),
          call(() => upload.uploadPart(2, "end")),
        ],
        { concurrency: 2 }
      );
      return described(yield* call(() => upload.complete(parts)));
    }),
  abortTwice: (env: GateTestEnv, key: string) =>
    Effect.gen(function* () {
      const upload = yield* call(() =>
        gatedBucket(env).createMultipartUpload(key)
      );
      yield* call(() => upload.abort());
      yield* call(() => upload.abort());
      return "aborted";
    }),
};

export type GateAction = keyof typeof actions;

export default class GateTest extends WorkerEntrypoint<GateTestEnv> {
  run(action: GateAction, key: string): Promise<unknown> {
    const answer: Effect.Effect<unknown, { message: string }> = actions[action](
      this.env,
      key
    );
    return Effect.runPromise(
      Effect.match(answer, {
        onFailure: ({ message }) => `error: ${message}`,
        onSuccess: (value) => value,
      })
    );
  }
}
