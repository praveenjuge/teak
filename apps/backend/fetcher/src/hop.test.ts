import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import type { PinnedFetch } from "../../../../packages/shared/files/ssrf";
import { it, runTest } from "../../../../packages/shared/testing/effectTest";
import { makeFetcher } from "./handler";
import { FETCHER_HOP_RESPONSE_HEADERS } from "./protocol";

const PUBLIC = "93.184.216.34";

const setup = (respond: (url: string) => Response) => {
  const calls: { addresses: string[]; init: RequestInit; url: string }[] = [];
  const pinnedFetch: PinnedFetch = (url, addresses, init) => {
    calls.push({ addresses, init, url });
    return Promise.resolve(respond(url));
  };
  const handle = makeFetcher({
    pinnedFetch,
    resolveDns: () => Promise.reject(new Error("unexpected lookup")),
  });
  const send = (path: string, body: Record<string, unknown>) =>
    handle(
      new Request(`http://fetcher${path}`, {
        body: JSON.stringify({
          addresses: [PUBLIC],
          headers: { accept: "application/json" },
          maxBytes: 1024,
          timeoutMs: 10_000,
          url: "https://api.example/post.json",
          ...body,
        }),
        method: "POST",
      })
    );
  const hop = (body: Record<string, unknown>) => send("/hop", body);
  const stream = (body: Record<string, unknown>) => send("/hop-stream", body);
  return { calls, hop, stream };
};

const MiB = 1024 * 1024;

const upstream = (chunks: number) => {
  const state = { cancelled: false, pulled: 0 };
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      state.cancelled = true;
    },
    pull(controller) {
      if (state.pulled === chunks) {
        controller.close();
        return;
      }
      state.pulled += 1;
      controller.enqueue(new Uint8Array(MiB).fill(state.pulled));
    },
  });
  return { body, state };
};

describe("fetcher hop", () => {
  it.live(
    "returns the upstream status, headers and body from the checked address",
    () =>
      Effect.gen(function* () {
        const { calls, hop } = setup(
          () =>
            new Response('{"ok":true}', {
              headers: { "content-type": "application/json" },
              status: 200,
            })
        );
        const response = yield* hop({});
        expect(response.status).toBe(200);
        expect(response.headers.get(FETCHER_HOP_RESPONSE_HEADERS.status)).toBe(
          "200"
        );
        expect(
          response.headers.get(FETCHER_HOP_RESPONSE_HEADERS.contentType)
        ).toBe("application/json");
        expect(yield* Effect.promise(() => response.text())).toBe(
          '{"ok":true}'
        );
        expect(calls.map(({ addresses, url }) => ({ addresses, url }))).toEqual(
          [{ addresses: [PUBLIC], url: "https://api.example/post.json" }]
        );
        expect(new Headers(calls[0]?.init.headers).get("accept")).toBe(
          "application/json"
        );
      })
  );

  test.each([
    ["a private address", { addresses: ["10.0.0.5"] }],
    [
      "a metadata address beside a public one",
      { addresses: [PUBLIC, "169.254.169.254"] },
    ],
    ["an IPv4-mapped loopback", { addresses: ["::ffff:127.0.0.1"] }],
    ["a private literal host", { url: "http://192.168.1.1/admin" }],
    ["a non-web port", { url: "https://api.example:8443/x" }],
  ])("refuses %s without connecting", (_name, body) =>
    runTest(
      Effect.gen(function* () {
        const { calls, hop } = setup(() => new Response("secret"));
        const response = yield* hop(body);
        expect(response.status).toBe(422);
        expect(yield* Effect.promise(() => response.json())).toEqual({
          error: "skipped",
          reason: "blocked_url",
        });
        expect(calls).toEqual([]);
      })
    )
  );

  it.live("returns a redirect as it is, without following it", () =>
    Effect.gen(function* () {
      const { calls, hop } = setup(() =>
        Response.redirect("http://169.254.169.254/latest", 302)
      );
      const response = yield* hop({});
      expect(response.status).toBe(200);
      expect(response.headers.get(FETCHER_HOP_RESPONSE_HEADERS.status)).toBe(
        "302"
      );
      expect(response.headers.get(FETCHER_HOP_RESPONSE_HEADERS.location)).toBe(
        "http://169.254.169.254/latest"
      );
      expect(calls).toHaveLength(1);
      expect(calls[0]?.init.redirect).toBe("manual");
    })
  );

  it.live(
    "returns at most one byte past the cap, so the caller sees the overflow",
    () =>
      Effect.gen(function* () {
        const { hop } = setup(
          () => new Response(new Uint8Array(5000).fill(65))
        );
        const response = yield* hop({ maxBytes: 10 });
        expect(response.status).toBe(200);
        expect(
          (yield* Effect.promise(() => response.arrayBuffer())).byteLength
        ).toBe(11);
      })
  );

  it.live("refuses a method other than GET or HEAD", () =>
    Effect.gen(function* () {
      const { calls, hop } = setup(() => new Response("ok"));
      const response = yield* hop({ method: "POST" });
      expect(response.status).toBe(400);
      expect(calls).toEqual([]);
    })
  );

  it.live("refuses request headers outside the allowlist", () =>
    Effect.gen(function* () {
      const { calls, hop } = setup(() => new Response("ok"));
      const response = yield* hop({ headers: { cookie: "session=1" } });
      expect(response.status).toBe(400);
      expect(calls).toEqual([]);
    })
  );
});

describe("fetcher streamed hop", () => {
  it.live("streams a body larger than a buffered hop may carry", () =>
    Effect.gen(function* () {
      const { hop, stream } = setup(
        () =>
          new Response(upstream(6).body, {
            headers: { "content-type": "audio/mpeg" },
          })
      );
      expect((yield* hop({ maxBytes: 10 * MiB })).status).toBe(400);

      const response = yield* stream({ maxBytes: 10 * MiB });
      expect(response.status).toBe(200);
      expect(
        response.headers.get(FETCHER_HOP_RESPONSE_HEADERS.contentType)
      ).toBe("audio/mpeg");
      expect(
        (yield* Effect.promise(() => response.arrayBuffer())).byteLength
      ).toBe(6 * MiB);
    })
  );

  it.live("stops one byte past the cap and cancels the upstream", () =>
    Effect.gen(function* () {
      const source = upstream(50);
      const { stream } = setup(() => new Response(source.body));
      const response = yield* stream({ maxBytes: 2 * MiB });
      expect(
        (yield* Effect.promise(() => response.arrayBuffer())).byteLength
      ).toBe(2 * MiB + 1);
      expect(source.state.cancelled).toBe(true);
      expect(source.state.pulled).toBeLessThan(50);
    })
  );

  it.live(
    "client cancellation releases a stalled upstream and its streaming slot",
    () =>
      Effect.gen(function* () {
        const reasons: unknown[] = [];
        const { stream } = setup(
          () =>
            new Response(
              new ReadableStream({
                cancel(reason) {
                  reasons.push(reason);
                },
              })
            )
        );
        const first = yield* stream({});
        expect(first.status).toBe(200);
        expect((yield* stream({})).status).toBe(503);
        yield* Effect.promise(() => first.body!.cancel("disconnected"));
        expect(reasons).toEqual(["disconnected"]);
        const next = yield* stream({});
        expect(next.status).toBe(200);
        yield* Effect.promise(() => next.body!.cancel());
      })
  );

  it.live(
    "one stream at a time, and the slot comes back when its body ends",
    () =>
      Effect.gen(function* () {
        const { hop, stream } = setup(() => new Response(upstream(4).body));
        const first = yield* stream({ maxBytes: 10 * MiB });
        expect((yield* stream({ maxBytes: 10 * MiB })).status).toBe(503);
        expect((yield* hop({})).status).toBe(200);

        expect(
          (yield* Effect.promise(() => first.arrayBuffer())).byteLength
        ).toBe(4 * MiB);
        expect((yield* stream({ maxBytes: 10 * MiB })).status).toBe(200);
      })
  );

  it.live("a refused address answers 422 and gives back the slot", () =>
    Effect.gen(function* () {
      const { calls, stream } = setup(() => new Response("secret"));
      const refused = yield* stream({ addresses: ["10.0.0.7"] });
      expect(refused.status).toBe(422);
      expect(yield* Effect.promise(() => refused.json())).toEqual({
        error: "skipped",
        reason: "blocked_url",
      });
      expect(calls).toEqual([]);
      expect((yield* stream({})).status).toBe(200);
    })
  );

  it.live("refuses more than the upload cap or five minutes", () =>
    Effect.gen(function* () {
      const { stream } = setup(() => new Response("ok"));
      expect((yield* stream({ maxBytes: 100 * MiB + 1 })).status).toBe(400);
      expect((yield* stream({ timeoutMs: 5 * 60 * 1000 + 1 })).status).toBe(
        400
      );
    })
  );
});
