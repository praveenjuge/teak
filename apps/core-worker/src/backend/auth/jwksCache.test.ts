import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { Effect } from "effect";
import { rsaKeyPair, secondsFromNow, signJwt } from "../test/jwtKit";
import {
  clearKeySets,
  isKeySetUnavailable,
  type KeySet,
  remoteKeySet,
  verifyJwt,
} from "./jwksCache";

const keyPair = async (kid: string) => {
  const { jwk, privateKey } = await rsaKeyPair(kid);
  return {
    jwk,
    sign: () => signJwt(privateKey, { sub: "user", exp: secondsFromNow(300) }),
  };
};

const jwtVerify = (token: string, keys: KeySet) =>
  Effect.runPromise(verifyJwt(token, keys, { algorithms: ["RS256"] }));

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
  test("reads a key set once and verifies tokens with it", async () => {
    const first = await keyPair("one");
    const { reads, spy } = serve(() => Response.json({ keys: [first.jwk] }));
    restore = () => spy.mockRestore();
    const keys = remoteKeySet("https://keys.test/a");
    await jwtVerify(await first.sign(), keys);
    await jwtVerify(await first.sign(), keys);
    expect(reads).toEqual(["https://keys.test/a"]);
  });

  test("a token naming a new key rereads the set once the cooldown passed", async () => {
    const first = await keyPair("one");
    const second = await keyPair("two");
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
    await jwtVerify(await first.sign(), keys);
    served = [first.jwk, second.jwk];
    // Within the cooldown, an unknown key is refused without a reread.
    await expect(jwtVerify(await second.sign(), keys)).rejects.toThrow();
    expect(reads).toHaveLength(1);
    now.mockReturnValue(start + 31_000);
    await jwtVerify(await second.sign(), keys);
    expect(reads).toHaveLength(2);
  });

  test("keys that can't be read fail as unavailable, and aren't cached", async () => {
    const first = await keyPair("one");
    // Down for the first read, up for the next.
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
    const failure = await jwtVerify(await first.sign(), keys).catch(
      (error: unknown) => error
    );
    expect(isKeySetUnavailable(failure)).toBe(true);
    await jwtVerify(await first.sign(), keys);
    expect(reads).toHaveLength(2);
  });

  // A Worker can't finish one request's fetch from another, so a read in
  // flight is never shared: in production a shared one hung the requests
  // waiting on it.
  test("requests that miss together each read the set themselves", async () => {
    const first = await keyPair("one");
    const { reads, spy } = serve(() => Response.json({ keys: [first.jwk] }));
    restore = () => spy.mockRestore();
    const keys = remoteKeySet("https://keys.test/d");
    const token = await first.sign();
    await Promise.all([jwtVerify(token, keys), jwtVerify(token, keys)]);
    expect(reads).toHaveLength(2);
    await jwtVerify(token, keys);
    expect(reads).toHaveLength(2);
  });

  test("a set older than ten minutes is read again", async () => {
    const first = await keyPair("one");
    const { reads, spy } = serve(() => Response.json({ keys: [first.jwk] }));
    const now = spyOn(Date, "now");
    restore = () => {
      spy.mockRestore();
      now.mockRestore();
    };
    const start = 1_800_000_000_000;
    now.mockReturnValue(start);
    const keys = remoteKeySet("https://keys.test/e");
    await jwtVerify(await first.sign(), keys);
    now.mockReturnValue(start + 9 * 60_000);
    await jwtVerify(await first.sign(), keys);
    expect(reads).toHaveLength(1);
    now.mockReturnValue(start + 11 * 60_000);
    await jwtVerify(await first.sign(), keys);
    expect(reads).toHaveLength(2);
  });
});
