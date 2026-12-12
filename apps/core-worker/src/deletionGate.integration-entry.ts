import { Effect } from "effect";
import { freezeObject, gatedBucket } from "./deletionGate";

export { ObjectDeletionGate } from "./deletionGate";

const handle = Effect.fn("gateRequest")(function* (
  request: Request,
  env: { BUCKET: R2Bucket; OBJECT_GATES: DurableObjectNamespace }
) {
  const path = new URL(request.url).pathname;
  const key = "users/exact-owner/account-deletion-e2e";
  if (path === "/freeze") {
    return Response.json({
      frozen: yield* Effect.tryPromise(() => freezeObject(env, key)),
    });
  }
  if (path === "/read") {
    return Response.json({
      present: Boolean(yield* Effect.tryPromise(() => env.BUCKET.head(key))),
    });
  }
  if (path === "/delete") {
    yield* Effect.tryPromise(() => env.BUCKET.delete(key));
    return new Response("deleted");
  }
  return yield* Effect.tryPromise(() =>
    gatedBucket(env).put(key, request.body)
  ).pipe(
    Effect.match({
      onFailure: () => new Response("fenced", { status: 409 }),
      onSuccess: () => new Response("written"),
    })
  );
});
export default {
  fetch(request: Request, env: Parameters<typeof handle>[1]) {
    return Effect.runPromise(handle(request, env), { signal: request.signal });
  },
};
