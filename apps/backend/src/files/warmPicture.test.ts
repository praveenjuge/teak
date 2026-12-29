import { afterEach, expect, it } from "@teak/shared/testing/effectTest";
import { Deferred, Effect, Fiber } from "effect";
import type { ReadEnv } from "../backend/reads/context";
import { setFileReadsLookup } from "../storage/fileCache";
import { warmPicture } from "./cachedReads";

// Making the usual sizes ahead of time must never hold up the pictures that a
// page is waiting for.

const env: ReadEnv = {
  WORKOS_CLIENT_ID: "client_test",
  FILES_BASE: "https://files.example.test/",
  FILES_SIGNING_SECRET: "test-signing-secret",
  R2_KEY_PREFIX: "",
};

afterEach(() => {
  setFileReadsLookup(() => undefined);
});

it.live("a large import warms one size at a time and leaves out most", () =>
  Effect.gen(function* () {
    let running = 0;
    let most = 0;
    const asked: string[] = [];
    const open = yield* Deferred.make<void>();
    setFileReadsLookup(() => ({
      fetch: ({ url }: Request) =>
        Effect.runPromise(
          Effect.gen(function* () {
            asked.push(url);
            running += 1;
            most = Math.max(most, running);
            yield* Deferred.await(open);
            running -= 1;
            return new Response("picture");
          })
        ),
    }));
    const pictures = Array.from({ length: 40 }, (_, index) =>
      warmPicture(env, `users/u1/cards/c${index}/file/a.png`, "image/png")
    );
    const all = yield* Effect.forkChild(
      Effect.all(pictures, { concurrency: "unbounded", discard: true })
    );
    yield* Effect.sleep("20 millis");
    yield* Deferred.succeed(open, undefined);
    yield* Fiber.join(all);
    expect(most).toBe(1);
    expect(asked).toHaveLength(8);

    yield* warmPicture(env, "users/u1/cards/next/file/a.gif", "image/gif");
    expect(asked).toHaveLength(9);
    yield* warmPicture(env, "users/u1/cards/next/file/a.svg", "image/svg+xml");
    expect(asked).toHaveLength(9);
  })
);
