import {
  type DnsResolver,
  RedirectError,
  SsrfError,
} from "@teak/shared/files/ssrf";
import {
  afterEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { failed, failureText } from "../test/effects";
import {
  assertUrlIsSafe as checkUrl,
  readBodyWithLimitEffect,
  safeFetchEffect,
} from "./safeFetch";

const safeFetch = (...args: Parameters<typeof safeFetchEffect>) =>
  safeFetchEffect(...args);
const readBodyWithLimit = (
  ...args: Parameters<typeof readBodyWithLimitEffect>
) => readBodyWithLimitEffect(...args);

const assertUrlIsSafe = (...args: Parameters<typeof checkUrl>) =>
  checkUrl(...args);

const resolveTo =
  (...addresses: string[]): DnsResolver =>
  () =>
    Promise.resolve(addresses);
const resolveFails: DnsResolver = () => {
  throw new Error("dns failure");
};
const resolveEmpty: DnsResolver = () => Promise.resolve([]);
const resolveUnused: DnsResolver = () => {
  throw new Error("DNS resolver should not have been called");
};

describe("assertUrlIsSafe", () => {
  it.live("resolves literal public IPs without DNS", () =>
    Effect.gen(function* () {
      const url = yield* assertUrlIsSafe("https://8.8.8.8/path", resolveUnused);
      expect(url.hostname).toBe("8.8.8.8");
    })
  );

  it.live("rejects literal private IPs", () =>
    Effect.gen(function* () {
      expect(
        yield* failed(assertUrlIsSafe("http://10.0.0.1", resolveUnused))
      ).toBeInstanceOf(SsrfError);
    })
  );

  it.live("allows hostnames that resolve to a public address", () =>
    Effect.gen(function* () {
      const url = yield* assertUrlIsSafe(
        "https://example.com",
        resolveTo("93.184.216.34")
      );
      expect(url.hostname).toBe("example.com");
    })
  );

  it.live("rejects hostnames that resolve to loopback or private space", () =>
    Effect.gen(function* () {
      expect(
        yield* failed(
          assertUrlIsSafe("http://internal.example.com", resolveTo("127.0.0.1"))
        )
      ).toBeInstanceOf(SsrfError);
      expect(
        yield* failed(
          assertUrlIsSafe("http://internal.example.com", resolveTo("10.0.0.5"))
        )
      ).toBeInstanceOf(SsrfError);
    })
  );

  it.live("rejects when any resolved address is private (DNS rebinding)", () =>
    Effect.gen(function* () {
      expect(
        yield* failed(
          assertUrlIsSafe(
            "http://rebind.example.com",
            resolveTo("93.184.216.34", "169.254.169.254")
          )
        )
      ).toBeInstanceOf(SsrfError);
    })
  );

  it.live("treats DNS failure and empty resolution as blocked", () =>
    Effect.gen(function* () {
      expect(
        yield* failed(assertUrlIsSafe("http://nope.example.com", resolveFails))
      ).toBeInstanceOf(SsrfError);
      expect(
        yield* failed(assertUrlIsSafe("http://nope.example.com", resolveEmpty))
      ).toBeInstanceOf(SsrfError);
    })
  );
});

describe("safeFetch", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it.live("blocks the request before fetch when the target is private", () =>
    Effect.gen(function* () {
      let called = false;
      globalThis.fetch = (() => {
        called = true;
        return Promise.resolve(new Response("nope"));
      }) as unknown as typeof fetch;

      expect(
        yield* failed(safeFetch("http://127.0.0.1", resolveUnused))
      ).toBeInstanceOf(SsrfError);
      expect(called).toBe(false);
    })
  );

  it.live("re-validates redirect hops and blocks internal redirects", () =>
    Effect.gen(function* () {
      const requested: string[] = [];
      globalThis.fetch = ((input: RequestInfo | URL) => {
        const target = typeof input === "string" ? input : input.toString();
        requested.push(target);
        return Promise.resolve(
          Response.redirect("http://169.254.169.254/latest/meta-data", 302)
        );
      }) as typeof fetch;

      expect(
        yield* failed(safeFetch("https://8.8.8.8/start", resolveUnused))
      ).toBeInstanceOf(SsrfError);
      expect(requested).toEqual(["https://8.8.8.8/start"]);
    })
  );

  it.live("returns the response for an allowed destination", () =>
    Effect.gen(function* () {
      globalThis.fetch = (() =>
        Promise.resolve(
          new Response("ok", { status: 200 })
        )) as unknown as typeof fetch;

      const { finalUrl, response } = yield* safeFetch(
        "https://8.8.8.8/data",
        resolveUnused
      );
      expect(finalUrl).toBe("https://8.8.8.8/data");
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.text())).toBe("ok");
    })
  );

  it.live(
    "a caller's hop limit replaces the 30 second one, body included",
    () =>
      Effect.gen(function* () {
        const signals: AbortSignal[] = [];
        const pinned = (
          _url: string,
          _addresses: string[],
          init: RequestInit
        ) => {
          signals.push(init.signal as AbortSignal);
          return Promise.resolve(new Response("ok"));
        };

        yield* safeFetch("https://8.8.8.8/a", resolveUnused, {}, pinned, 0, 20);
        yield* safeFetch("https://8.8.8.8/b", resolveUnused, {}, pinned, 0);
        yield* Effect.promise(
          () => new Promise((resolve) => setTimeout(resolve, 50))
        );

        expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
      })
  );

  it.live("reports the URL of the hop that answered after redirects", () =>
    Effect.gen(function* () {
      globalThis.fetch = ((input: RequestInfo | URL) =>
        Promise.resolve(
          String(input) === "https://8.8.8.8/start"
            ? new Response(null, { headers: { location: "/end" }, status: 301 })
            : new Response("ok")
        )) as typeof fetch;

      const { finalUrl } = yield* safeFetch(
        "https://8.8.8.8/start",
        resolveUnused
      );
      expect(finalUrl).toBe("https://8.8.8.8/end");
    })
  );

  it.live("fails a redirect loop as a redirect error, not a refused URL", () =>
    Effect.gen(function* () {
      globalThis.fetch = (() =>
        Promise.resolve(
          new Response(null, { headers: { location: "/again" }, status: 302 })
        )) as unknown as typeof fetch;

      const error = yield* Effect.promise(() =>
        Effect.runPromise(
          safeFetch("https://8.8.8.8/start", resolveUnused)
        ).catch((caught: unknown) => caught)
      );
      expect(error).toBeInstanceOf(RedirectError);
      expect((error as RedirectError).reason).toBe("too_many_redirects");
    })
  );

  it.live(
    "a caller can allow a longer redirect chain, every hop still checked",
    () =>
      Effect.gen(function* () {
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
        const error = yield* Effect.promise(() =>
          Effect.runPromise(
            safeFetch("https://8.8.8.8/hop0", resolveUnused)
          ).catch((caught: unknown) => caught)
        );
        expect((error as RedirectError).reason).toBe("too_many_redirects");
        expect(refused).toHaveLength(6);

        const followed: string[] = [];
        globalThis.fetch = chain(followed);
        const { finalUrl, response } = yield* safeFetch(
          "https://8.8.8.8/hop0",
          resolveUnused,
          {},
          undefined,
          8
        );
        expect(finalUrl).toBe("https://8.8.8.8/hop6");
        expect(yield* Effect.promise(() => response.text())).toBe("audio");
        expect(followed).toHaveLength(7);
      })
  );

  it.live("passes only validated DNS addresses to the connection", () =>
    Effect.gen(function* () {
      const pinned = (url: string, addresses: string[], init: RequestInit) => {
        expect(url).toBe("https://example.com/");
        expect(addresses).toEqual(["93.184.216.34"]);
        expect(init.redirect).toBe("manual");
        expect(init.signal).toBeInstanceOf(AbortSignal);
        return Promise.resolve(new Response("ok"));
      };

      const { response } = yield* safeFetch(
        "https://example.com/",
        resolveTo("93.184.216.34"),
        {},
        pinned
      );
      expect(yield* Effect.promise(() => response.text())).toBe("ok");
    })
  );
});

describe("readBodyWithLimit", () => {
  it.live("reads a response at the byte limit", () =>
    Effect.gen(function* () {
      const bytes = yield* readBodyWithLimit(new Response("abcd"), 4);
      expect(new TextDecoder().decode(bytes)).toBe("abcd");
    })
  );

  it.live("cancels and rejects a streamed response over the byte limit", () =>
    Effect.gen(function* () {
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

      expect(yield* failureText(readBodyWithLimit(response, 4))).toContain(
        "body_too_large"
      );
      expect(cancelled).toBe(true);
    })
  );
});

it.live("interrupting a stalled read cancels and unlocks the source", () =>
  Effect.gen(function* () {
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
    const result = yield* Effect.promise(() =>
      Effect.runPromiseExit(readBodyWithLimitEffect(new Response(body), 100), {
        signal: controller.signal,
      })
    );
    expect(result._tag).toBe("Failure");
    expect(cancelled).toBe(true);
    expect(body.locked).toBe(false);
  })
);

it.live("interrupting a pinned request aborts the underlying fetch", () =>
  Effect.gen(function* () {
    const controller = new AbortController();
    let aborted = false;
    const result = yield* Effect.promise(() =>
      Effect.runPromiseExit(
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
      )
    );
    expect(result._tag).toBe("Failure");
    expect(aborted).toBe(true);
  })
);
