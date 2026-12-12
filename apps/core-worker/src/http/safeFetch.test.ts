import { afterEach, describe, expect, test } from "bun:test";
import {
  type DnsResolver,
  RedirectError,
  SsrfError,
} from "@teak/shared/files/ssrf";
import { Effect } from "effect";
import {
  assertUrlIsSafe as checkUrl,
  readBodyWithLimitEffect,
  safeFetchEffect,
} from "./safeFetch";

const safeFetch = (...args: Parameters<typeof safeFetchEffect>) =>
  Effect.runPromise(safeFetchEffect(...args));
const readBodyWithLimit = (
  ...args: Parameters<typeof readBodyWithLimitEffect>
) => Effect.runPromise(readBodyWithLimitEffect(...args));

const assertUrlIsSafe = (...args: Parameters<typeof checkUrl>) =>
  Effect.runPromise(checkUrl(...args));

const resolveTo =
  (...addresses: string[]): DnsResolver =>
  async () =>
    addresses;
const resolveFails: DnsResolver = () => {
  throw new Error("dns failure");
};
const resolveEmpty: DnsResolver = async () => [];
const resolveUnused: DnsResolver = () => {
  throw new Error("DNS resolver should not have been called");
};

describe("assertUrlIsSafe", () => {
  test("resolves literal public IPs without DNS", async () => {
    const url = await assertUrlIsSafe("https://8.8.8.8/path", resolveUnused);
    expect(url.hostname).toBe("8.8.8.8");
  });

  test("rejects literal private IPs", async () => {
    await expect(
      assertUrlIsSafe("http://10.0.0.1", resolveUnused)
    ).rejects.toBeInstanceOf(SsrfError);
  });

  test("allows hostnames that resolve to a public address", async () => {
    const url = await assertUrlIsSafe(
      "https://example.com",
      resolveTo("93.184.216.34")
    );
    expect(url.hostname).toBe("example.com");
  });

  test("rejects hostnames that resolve to loopback or private space", async () => {
    await expect(
      assertUrlIsSafe("http://internal.example.com", resolveTo("127.0.0.1"))
    ).rejects.toBeInstanceOf(SsrfError);
    await expect(
      assertUrlIsSafe("http://internal.example.com", resolveTo("10.0.0.5"))
    ).rejects.toBeInstanceOf(SsrfError);
  });

  test("rejects when any resolved address is private (DNS rebinding)", async () => {
    await expect(
      assertUrlIsSafe(
        "http://rebind.example.com",
        resolveTo("93.184.216.34", "169.254.169.254")
      )
    ).rejects.toBeInstanceOf(SsrfError);
  });

  test("treats DNS failure and empty resolution as blocked", async () => {
    await expect(
      assertUrlIsSafe("http://nope.example.com", resolveFails)
    ).rejects.toBeInstanceOf(SsrfError);
    await expect(
      assertUrlIsSafe("http://nope.example.com", resolveEmpty)
    ).rejects.toBeInstanceOf(SsrfError);
  });
});

describe("safeFetch", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test("blocks the request before fetch when the target is private", async () => {
    let called = false;
    globalThis.fetch = (() => {
      called = true;
      return Promise.resolve(new Response("nope"));
    }) as unknown as typeof fetch;

    await expect(
      safeFetch("http://127.0.0.1", resolveUnused)
    ).rejects.toBeInstanceOf(SsrfError);
    expect(called).toBe(false);
  });

  test("re-validates redirect hops and blocks internal redirects", async () => {
    const requested: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const target = typeof input === "string" ? input : input.toString();
      requested.push(target);
      return Promise.resolve(
        Response.redirect("http://169.254.169.254/latest/meta-data", 302)
      );
    }) as typeof fetch;

    await expect(
      safeFetch("https://8.8.8.8/start", resolveUnused)
    ).rejects.toBeInstanceOf(SsrfError);
    expect(requested).toEqual(["https://8.8.8.8/start"]);
  });

  test("returns the response for an allowed destination", async () => {
    globalThis.fetch = (async () =>
      new Response("ok", { status: 200 })) as unknown as typeof fetch;

    const { finalUrl, response } = await safeFetch(
      "https://8.8.8.8/data",
      resolveUnused
    );
    expect(finalUrl).toBe("https://8.8.8.8/data");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok");
  });

  test("a caller's hop limit replaces the 30 second one, body included", async () => {
    const signals: AbortSignal[] = [];
    const pinned = (_url: string, _addresses: string[], init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      return Promise.resolve(new Response("ok"));
    };

    await safeFetch("https://8.8.8.8/a", resolveUnused, {}, pinned, 0, 20);
    await safeFetch("https://8.8.8.8/b", resolveUnused, {}, pinned, 0);
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
  });

  test("reports the URL of the hop that answered after redirects", async () => {
    globalThis.fetch = ((input: RequestInfo | URL) =>
      Promise.resolve(
        String(input) === "https://8.8.8.8/start"
          ? new Response(null, { headers: { location: "/end" }, status: 301 })
          : new Response("ok")
      )) as typeof fetch;

    const { finalUrl } = await safeFetch(
      "https://8.8.8.8/start",
      resolveUnused
    );
    expect(finalUrl).toBe("https://8.8.8.8/end");
  });

  test("fails a redirect loop as a redirect error, not a refused URL", async () => {
    globalThis.fetch = (() =>
      Promise.resolve(
        new Response(null, { headers: { location: "/again" }, status: 302 })
      )) as unknown as typeof fetch;

    const error = await safeFetch("https://8.8.8.8/start", resolveUnused).catch(
      (caught: unknown) => caught
    );
    expect(error).toBeInstanceOf(RedirectError);
    expect((error as RedirectError).reason).toBe("too_many_redirects");
  });

  test("a caller can allow a longer redirect chain, every hop still checked", async () => {
    const chain = (requests: string[]) =>
      ((input: RequestInfo | URL) => {
        const url = new URL(String(input));
        requests.push(url.pathname);
        const hop = Number(url.pathname.slice("/hop".length) || 0);
        return Promise.resolve(
          hop < 6
            ? new Response(null, {
                headers: { location: `/hop${hop + 1}` },
                status: 302,
              })
            : new Response("audio")
        );
      }) as typeof fetch;

    const refused: string[] = [];
    globalThis.fetch = chain(refused);
    const error = await safeFetch("https://8.8.8.8/hop0", resolveUnused).catch(
      (caught: unknown) => caught
    );
    expect((error as RedirectError).reason).toBe("too_many_redirects");
    expect(refused).toHaveLength(6);

    const followed: string[] = [];
    globalThis.fetch = chain(followed);
    const { finalUrl, response } = await safeFetch(
      "https://8.8.8.8/hop0",
      resolveUnused,
      {},
      undefined,
      8
    );
    expect(finalUrl).toBe("https://8.8.8.8/hop6");
    expect(await response.text()).toBe("audio");
    expect(followed).toHaveLength(7);
  });

  test("passes only validated DNS addresses to the connection", async () => {
    const pinned = (url: string, addresses: string[], init: RequestInit) => {
      expect(url).toBe("https://example.com/");
      expect(addresses).toEqual(["93.184.216.34"]);
      expect(init.redirect).toBe("manual");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      return Promise.resolve(new Response("ok"));
    };

    const { response } = await safeFetch(
      "https://example.com/",
      resolveTo("93.184.216.34"),
      {},
      pinned
    );
    expect(await response.text()).toBe("ok");
  });
});

describe("readBodyWithLimit", () => {
  test("reads a response at the byte limit", async () => {
    const bytes = await readBodyWithLimit(new Response("abcd"), 4);
    expect(new TextDecoder().decode(bytes)).toBe("abcd");
  });

  test("cancels and rejects a streamed response over the byte limit", async () => {
    let cancelled = false;
    const response = new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
        start(controller) {
          controller.enqueue(new TextEncoder().encode("abc"));
          controller.enqueue(new TextEncoder().encode("def"));
        },
      })
    );

    await expect(readBodyWithLimit(response, 4)).rejects.toThrow(
      "body_too_large"
    );
    expect(cancelled).toBe(true);
  });
});

test("interrupting a stalled read cancels and unlocks the source", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull() {
      controller.abort();
    },
    cancel() {
      cancelled = true;
    },
  });
  const result = await Effect.runPromiseExit(
    readBodyWithLimitEffect(new Response(body), 100),
    { signal: controller.signal }
  );
  expect(result._tag).toBe("Failure");
  expect(cancelled).toBe(true);
  expect(body.locked).toBe(false);
});

test("interrupting a pinned request aborts the underlying fetch", async () => {
  const controller = new AbortController();
  let aborted = false;
  const result = await Effect.runPromiseExit(
    safeFetchEffect(
      "https://8.8.8.8",
      resolveUnused,
      {},
      (_url, _addresses, init) =>
        new Promise<Response>((_, reject) => {
          init.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new Error("aborted"));
          });
          controller.abort();
        })
    ),
    { signal: controller.signal }
  );
  expect(result._tag).toBe("Failure");
  expect(aborted).toBe(true);
});
