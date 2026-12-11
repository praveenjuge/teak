import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { exportJWK, generateKeyPair, jwtVerify, SignJWT } from "jose";
import { clearKeySets, JwksUnavailable, remoteKeySet } from "./jwksCache";

const keyPair = async (kid: string) => {
  const { privateKey, publicKey } = await generateKeyPair("RS256", {
    extractable: true,
  });
  return {
    jwk: { ...(await exportJWK(publicKey)), alg: "RS256", kid, use: "sig" },
    sign: () =>
      new SignJWT({ sub: "user" })
        .setProtectedHeader({ alg: "RS256", kid })
        .setExpirationTime("5m")
        .sign(privateKey),
  };
};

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
    expect(failure).toBeInstanceOf(JwksUnavailable);
    await jwtVerify(await first.sign(), keys);
    expect(reads).toHaveLength(2);
  });
});
