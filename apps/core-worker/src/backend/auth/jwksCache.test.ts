import { spyOn } from "bun:test";
import { afterEach, describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { rsaKeyPair, secondsFromNow, signJwt } from "../test/jwtKit";
import {
  clearKeySets,
  isKeySetUnavailable,
  type KeySet,
  remoteKeySet,
  verifyJwt,
} from "./jwksCache";

const keyPair = Effect.fnUntraced(function* (kid: string) {
  const { jwk, privateKey } = yield* rsaKeyPair(kid);
  return {
    jwk,
    sign: () =>
      Effect.runPromise(
        signJwt(privateKey, { sub: "user", exp: secondsFromNow(300) })
      ),
  };
});

const jwtVerify = (token: string, keys: KeySet) =>
  verifyJwt(token, keys, { algorithms: ["RS256"] });

const serve = (answer: () => Response) => {
  const reads: string[] = [];
  const spy = spyOn(globalThis, "fetch").mockImplementation(((
    input: RequestInfo | URL
  ) => {
    reads.push(String(input instanceof Request ? input.url : input));
    return Promise.resolve(answer());
  }) as typeof fetch);
  return { reads, spy };
};

let restore: (() => void) | undefined;
afterEach(() => {
  restore?.();
  clearKeySets();
});

describe("the JWKS cache", () => {
  it.live("reads a key set once and verifies tokens with it", () =>
    Effect.gen(function* () {
      const first = yield* keyPair("one");
      const { reads, spy } = serve(() => Response.json({ keys: [first.jwk] }));
      restore = () => spy.mockRestore();
      const keys = remoteKeySet("https://keys.test/a");
      yield* jwtVerify(yield* Effect.promise(() => first.sign()), keys);
      yield* jwtVerify(yield* Effect.promise(() => first.sign()), keys);
      expect(reads).toEqual(["https://keys.test/a"]);
    })
  );

  it.live(
    "a token naming a new key rereads the set once the cooldown passed",
    () =>
      Effect.gen(function* () {
        const first = yield* keyPair("one");
        const second = yield* keyPair("two");
        let served = [first.jwk];
        const { reads, spy } = serve(() => Response.json({ keys: served }));
        const now = spyOn(Date, "now");
        restore = () => {
          spy.mockRestore();
          now.mockRestore();
        };
        const start = 1_800_000_000_000;
        now.mockReturnValue(start);
        const keys = remoteKeySet("https://keys.test/b");
        yield* jwtVerify(yield* Effect.promise(() => first.sign()), keys);
        served = [first.jwk, second.jwk];
        yield* Effect.flatMap(
          Effect.promise(() => second.sign()),
          (token) =>
            Effect.promise(() =>
              expect(
                Effect.runPromise(jwtVerify(token, keys))
              ).rejects.toThrow()
            )
        );
        expect(reads).toHaveLength(1);
        now.mockReturnValue(start + 31_000);
        yield* jwtVerify(yield* Effect.promise(() => second.sign()), keys);
        expect(reads).toHaveLength(2);
      })
  );

  it.live(
    "keys that can't be read fail as unavailable, and aren't cached",
    () =>
      Effect.gen(function* () {
        const first = yield* keyPair("one");
        const answers = [
          () => new Response("down", { status: 503 }),
          () => Response.json({ keys: [first.jwk] }),
        ];
        const { reads, spy } = serve(() => {
          const answer = answers.shift();
          if (!answer) {
            throw new Error("read more often than expected");
          }
          return answer();
        });
        restore = () => spy.mockRestore();
        const keys = remoteKeySet("https://keys.test/c");
        const failure = yield* Effect.flatMap(
          Effect.promise(() => first.sign()),
          (token) =>
            Effect.promise(() =>
              Effect.runPromise(jwtVerify(token, keys)).catch(
                (error: unknown) => error
              )
            )
        );
        expect(isKeySetUnavailable(failure)).toBe(true);
        yield* jwtVerify(yield* Effect.promise(() => first.sign()), keys);
        expect(reads).toHaveLength(2);
      })
  );

  // A Worker can't finish one request's fetch from another, so a read in
  // flight is never shared: in production a shared one hung the requests
  // waiting on it.
  it.live("requests that miss together each read the set themselves", () =>
    Effect.gen(function* () {
      const first = yield* keyPair("one");
      const { reads, spy } = serve(() => Response.json({ keys: [first.jwk] }));
      restore = () => spy.mockRestore();
      const keys = remoteKeySet("https://keys.test/d");
      const token = yield* Effect.promise(() => first.sign());
      yield* Effect.all([jwtVerify(token, keys), jwtVerify(token, keys)], {
        concurrency: "unbounded",
      });
      expect(reads).toHaveLength(2);
      yield* jwtVerify(token, keys);
      expect(reads).toHaveLength(2);
    })
  );

  it.live("a set older than ten minutes is read again", () =>
    Effect.gen(function* () {
      const first = yield* keyPair("one");
      const { reads, spy } = serve(() => Response.json({ keys: [first.jwk] }));
      const now = spyOn(Date, "now");
      restore = () => {
        spy.mockRestore();
        now.mockRestore();
      };
      const start = 1_800_000_000_000;
      now.mockReturnValue(start);
      const keys = remoteKeySet("https://keys.test/e");
      yield* jwtVerify(yield* Effect.promise(() => first.sign()), keys);
      now.mockReturnValue(start + 9 * 60_000);
      yield* jwtVerify(yield* Effect.promise(() => first.sign()), keys);
      expect(reads).toHaveLength(1);
      now.mockReturnValue(start + 11 * 60_000);
      yield* jwtVerify(yield* Effect.promise(() => first.sign()), keys);
      expect(reads).toHaveLength(2);
    })
  );
});
