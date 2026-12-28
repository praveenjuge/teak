import { describe, expect, test } from "bun:test";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import type { DnsAnswer, DnsLookup } from "../http/dns";
import { checkLink } from "./linkCheck";
import { createContainerPinnedFetch } from "../media/pinnedHop";
import type { FilesOpsEnv } from "./ops";
import type { FilesLinkCheckResult } from "../protocol";
import { createContainerNetwork } from "../test/cardProcessingKit";
import { runOp } from "../test/opsHarness";

const PUBLIC = "93.184.216.34";

const dns = (
  records: Record<
    string,
    Partial<Record<"A" | "AAAA", DnsAnswer | "throw">> | undefined
  >
): DnsLookup & { queries: string[] } => {
  const queries: string[] = [];
  const lookup: DnsLookup = (hostname, type) => {
    queries.push(`${hostname} ${type}`);
    const answer = records[hostname]?.[type] ?? { addresses: [], status: 3 };
    return answer === "throw"
      ? Promise.reject(new Error("doh_unavailable"))
      : Promise.resolve(answer);
  };
  return Object.assign(lookup, { queries });
};

const resolves = (address = PUBLIC) => ({
  A: { addresses: [address], status: 0 },
  AAAA: { addresses: [], status: 0 },
});

interface Upstream {
  method: string;
  url: string;
}

const network = (
  route: (url: string, method: string) => Response | undefined
) => {
  const seen: Upstream[] = [];
  const container = createContainerNetwork((url, init) => {
    const method = init.method ?? "GET";
    seen.push({ method, url });
    return route(url, method);
  });
  return {
    hop: createContainerPinnedFetch(container.env, { maxBytes: 1 }),
    seen,
  };
};

const check = (
  url: string,
  route: (url: string, method: string) => Response | undefined,
  lookup: DnsLookup = dns({ "example.com": resolves() })
) => {
  const net = network(route);
  return {
    result: checkLink({ url }, { hop: net.hop, lookup }),
    seen: net.seen,
  };
};

const status = (code: number) => () =>
  new Response(code === 204 ? null : "body", { status: code });

describe("check-link status table", () => {
  test.each([
    [200, { httpStatus: 200, outcome: "alive", reason: "ok" }],
    [404, { httpStatus: 404, outcome: "dead", reason: "http_404" }],
    [403, { httpStatus: 403, outcome: "unsure", reason: "http_status" }],
    [500, { httpStatus: 500, outcome: "unsure", reason: "http_status" }],
  ] as const)("HTTP %d is %o", (code, expected) =>
    runTest(
      Effect.gen(function* () {
        const { result, seen } = check(
          "https://example.com/page",
          status(code)
        );
        expect(yield* result).toEqual(expected as FilesLinkCheckResult);
        expect(seen).toEqual([
          { method: "HEAD", url: "https://example.com/page" },
        ]);
      })
    )
  );
});

describe("check-link redirects", () => {
  it.live("a 404 three redirects away is dead", () =>
    Effect.gen(function* () {
      const { result, seen } = check("https://example.com/a", (url) => {
        const path = new URL(url).pathname;
        const next = { "/a": "/b", "/b": "/c", "/c": "/gone" }[path];
        return next
          ? new Response(null, { headers: { location: next }, status: 301 })
          : new Response(null, { status: 404 });
      });
      expect(yield* result).toEqual({
        httpStatus: 404,
        outcome: "dead",
        reason: "http_404",
      });
      expect(seen.map((hop) => new URL(hop.url).pathname)).toEqual([
        "/a",
        "/b",
        "/c",
        "/gone",
      ]);
    })
  );

  it.live("follows five redirects and gives up on the sixth", () =>
    Effect.gen(function* () {
      const { result, seen } = check(
        "https://example.com/0",
        (url) =>
          new Response(null, {
            headers: {
              location: `/${Number(new URL(url).pathname.slice(1)) + 1}`,
            },
            status: 302,
          })
      );
      expect(yield* result).toEqual({
        httpStatus: 302,
        outcome: "unsure",
        reason: "redirects",
      });
      expect(seen).toHaveLength(6);
    })
  );

  it.live("a redirect loop is unsure, never dead", () =>
    Effect.gen(function* () {
      const { result } = check(
        "https://example.com/loop",
        () =>
          new Response(null, { headers: { location: "/loop" }, status: 307 })
      );
      expect((yield* result).outcome).toBe("unsure");
    })
  );

  test.each([
    ["a private address", "http://10.0.0.7/admin"],
    ["the metadata address", "http://169.254.169.254/latest"],
    ["a non-web port", "https://example.com:8443/x"],
  ])("a redirect to %s is unsure and never requested", (_name, location) =>
    runTest(
      Effect.gen(function* () {
        const { result, seen } = check("https://example.com/r", () =>
          Response.redirect(location, 302)
        );
        expect(yield* result).toEqual({ outcome: "unsure", reason: "blocked" });
        expect(seen).toHaveLength(1);
      })
    )
  );

  it.live(
    "a redirect to a host that resolves to a private address is unsure",
    () =>
      Effect.gen(function* () {
        const { result, seen } = check(
          "https://example.com/r",
          () => Response.redirect("https://internal.example/", 302),
          dns({
            "example.com": resolves(),
            "internal.example": resolves("10.1.2.3"),
          })
        );
        expect(yield* result).toEqual({ outcome: "unsure", reason: "blocked" });
        expect(seen).toHaveLength(1);
      })
  );

  it.live(
    "checks each redirect's host again, and a redirect to a gone domain is dead",
    () =>
      Effect.gen(function* () {
        const lookup = dns({ "example.com": resolves() });
        const { result } = check(
          "https://example.com/moved",
          () => Response.redirect("https://gone.example/", 301),
          lookup
        );
        expect(yield* result).toEqual({ outcome: "dead", reason: "dns" });
        expect(lookup.queries.sort()).toEqual([
          "example.com A",
          "example.com AAAA",
          "gone.example A",
          "gone.example AAAA",
        ]);
      })
  );
});

describe("check-link DNS", () => {
  it.live(
    "a domain whose A and AAAA both answer NXDOMAIN is dead, without a request",
    () =>
      Effect.gen(function* () {
        const { result, seen } = check(
          "https://no-longer-here.example/",
          status(200),
          dns({})
        );
        expect(yield* result).toEqual({ outcome: "dead", reason: "dns" });
        expect(seen).toEqual([]);
      })
  );

  test.each([
    [
      "SERVFAIL",
      {
        A: { addresses: [], status: 2 },
        AAAA: { addresses: [], status: 2 },
      },
    ],
    ["two failed lookups", { A: "throw" as const, AAAA: "throw" as const }],
  ])("%s is unsure", (_name, records) =>
    runTest(
      Effect.gen(function* () {
        const { result, seen } = check(
          "https://flaky.example/",
          status(404),
          dns({ "flaky.example": records })
        );
        expect(yield* result).toEqual({
          outcome: "unsure",
          reason: "dns_error",
        });
        expect(seen).toEqual([]);
      })
    )
  );

  it.live(
    "a host with a public and a private address is unsure, without asking the link fetcher",
    () =>
      Effect.gen(function* () {
        let hops = 0;
        const result = yield* checkLink(
          { url: "https://split.example/" },
          {
            hop: () => {
              hops += 1;
              return Promise.resolve(new Response(null, { status: 404 }));
            },
            lookup: dns({
              "split.example": {
                A: { addresses: [PUBLIC, "192.168.0.4"], status: 0 },
                AAAA: { addresses: [], status: 0 },
              },
            }),
          }
        );
        expect(result).toEqual({ outcome: "unsure", reason: "blocked" });
        expect(hops).toBe(0);
      })
  );
});

describe("check-link requests", () => {
  test.each([405, 501])("falls back to GET when HEAD gets %d", (refused) =>
    runTest(
      Effect.gen(function* () {
        const { result, seen } = check(
          "https://example.com/",
          (_url, method) =>
            method === "HEAD"
              ? new Response(null, { status: refused })
              : new Response("Not here", { status: 404 })
        );
        expect(yield* result).toEqual({
          httpStatus: 404,
          outcome: "dead",
          reason: "http_404",
        });
        expect(seen.map((hop) => hop.method)).toEqual(["HEAD", "GET"]);
      })
    )
  );

  it.live("a URL the policy refuses is unsure without a lookup", () =>
    Effect.gen(function* () {
      const lookup = dns({});
      const { result, seen } = check(
        "http://127.0.0.1/admin",
        status(404),
        lookup
      );
      expect(yield* result).toEqual({ outcome: "unsure", reason: "blocked" });
      expect(lookup.queries).toEqual([]);
      expect(seen).toEqual([]);
    })
  );

  it.live("the Container refusing the address is unsure", () =>
    Effect.gen(function* () {
      const container = createContainerNetwork(() => new Response("secret"));
      const result = yield* checkLink(
        { url: "https://example.com/" },
        {
          hop: (url, _addresses, init) =>
            createContainerPinnedFetch(container.env)(url, ["10.0.0.1"], init),
          lookup: dns({ "example.com": resolves() }),
        }
      );
      expect(result).toEqual({ outcome: "unsure", reason: "blocked" });
      expect(container.requests).toEqual([]);
    })
  );

  it.live("a connection that fails is unsure", () =>
    Effect.gen(function* () {
      const result = yield* checkLink(
        { url: "https://example.com/" },
        {
          hop: () => Promise.reject(new TypeError("fetch failed: reset")),
          lookup: dns({ "example.com": resolves() }),
        }
      );
      expect(result).toEqual({ outcome: "unsure", reason: "fetch_failed" });
    })
  );

  it.live("a host that never answers is unsure once the time is up", () =>
    Effect.gen(function* () {
      const started = Date.now();
      const result = yield* checkLink(
        { url: "https://example.com/" },
        {
          hop: () => new Promise<Response>(() => undefined),
          lookup: dns({ "example.com": resolves() }),
          timeoutMs: 50,
        }
      );
      expect(result).toEqual({ outcome: "unsure", reason: "timeout" });
      expect(Date.now() - started).toBeLessThan(1000);
    })
  );
});

describe("the check-link op", () => {
  const SECRET = "test-secret";

  const untouchableBucket = new Proxy(
    {},
    {
      get: (_target, name) => {
        throw new Error(`check-link touched R2: ${String(name)}`);
      },
    }
  );

  const sendOp = (params: unknown, env: Partial<FilesOpsEnv> = {}) =>
    Effect.gen(function* () {
      const { body, outcome } = yield* Effect.promise(() =>
        runOp(
          {
            BUCKET: untouchableBucket as never,
            FILES_SIGNING_SECRET: SECRET,
            ...env,
          },
          "check-link",
          params as Record<string, unknown>
        )
      );
      return { body: body as { data?: unknown }, outcome };
    });

  it.live("checks a link at an address through the link fetcher", () =>
    Effect.gen(function* () {
      const container = createContainerNetwork(
        () => new Response(null, { status: 410 })
      );
      const { body, outcome: code } = yield* sendOp(
        { url: `http://${PUBLIC}/gone` },
        container.env
      );
      expect(code).toBe("ok");
      expect(body.data).toEqual({
        httpStatus: 410,
        outcome: "dead",
        reason: "http_410",
      });
      expect(container.requests).toEqual([
        { addresses: [PUBLIC], url: `http://${PUBLIC}/gone` },
      ]);
    })
  );

  it.live("answers unsure when the link fetcher is missing", () =>
    Effect.gen(function* () {
      const { body, outcome: code } = yield* sendOp({
        url: `https://${PUBLIC}/`,
      });
      expect(code).toBe("ok");
      expect(body.data).toEqual({
        outcome: "unsure",
        reason: "fetcher_unavailable",
      });
    })
  );

  test.each([
    ["no URL", {}],
    ["a URL that is not http", { url: "ftp://example.com/file" }],
  ])("refuses %s", (_name, params) =>
    runTest(
      Effect.gen(function* () {
        const { outcome: code } = yield* sendOp(params);
        expect(code).toBe("INVALID_INPUT");
      })
    )
  );
});
