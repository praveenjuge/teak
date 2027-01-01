import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { WARM_START_WINDOW_MS } from "../media/containerPool";
import { fetcherJson, wakeLinkFetcher } from "../media/linkFetcher";
import { INSTANCE_BUSY_STATUS } from "../media/mediaRenderer";
import { Containers } from "./containers";

const fakeNamespace = (
  answer: (name: string, request: Request) => Response
) => {
  const seen: string[] = [];
  const namespace = {
    get: (id: { name: string }) => ({
      fetch: (request: Request) => {
        seen.push(
          `${id.name} ${request.method} ${new URL(request.url).pathname}`
        );
        return Promise.resolve(answer(id.name, request));
      },
    }),
    idFromName: (name: string) => ({ name }),
  } as unknown as DurableObjectNamespace;
  return { namespace, seen };
};

const post = (path: string) => ({
  body: () => Promise.resolve({ body: "{}", contentType: "application/json" }),
  path,
  timeoutMs: 1000,
});

describe("Containers", () => {
  it.live("post tries the next instance while one is busy", () =>
    Effect.gen(function* () {
      const { namespace, seen } = fakeNamespace((name) =>
        name === "fetcher-0"
          ? new Response(null, { status: INSTANCE_BUSY_STATUS })
          : new Response("ok")
      );
      const containers = Containers.make(
        { LINK_FETCHER: namespace, LINK_FETCHER_INSTANCES: "2" },
        Effect.succeed(0)
      );
      const response = yield* containers.post("fetcher", post("/hop"));
      expect(yield* Effect.promise(() => response.text())).toBe("ok");
      expect(seen).toEqual(["fetcher-0 POST /hop", "fetcher-1 POST /hop"]);
    })
  );

  it.effect("post keeps link fetches on one instance, then moves on", () =>
    Effect.gen(function* () {
      const { namespace, seen } = fakeNamespace(() => new Response("ok"));
      // Each op makes its own service, as separate workflow steps do.
      const fetchOnce = Effect.suspend(() =>
        Containers.make({
          LINK_FETCHER: namespace,
          LINK_FETCHER_INSTANCES: "4",
        }).post("fetcher", post("/hop"))
      );
      const windows: string[][] = [];
      for (let window = 0; window < 5; window += 1) {
        seen.length = 0;
        for (let call = 0; call < 8; call += 1) {
          yield* fetchOnce;
        }
        windows.push([...new Set(seen.map((line) => line.split(" ")[0]))]);
        yield* TestClock.adjust(WARM_START_WINDOW_MS);
      }
      expect(windows).toEqual([
        ["fetcher-0"],
        ["fetcher-1"],
        ["fetcher-2"],
        ["fetcher-3"],
        ["fetcher-0"],
      ]);
    })
  );

  it.effect("a probe starts the instance the next job goes to", () =>
    Effect.gen(function* () {
      const { namespace, seen } = fakeNamespace(() => new Response("ok"));
      const containers = Containers.make({
        MEDIA_RENDERER: namespace,
        MEDIA_RENDERER_INSTANCES: "4",
      });
      yield* TestClock.adjust(WARM_START_WINDOW_MS);
      yield* containers.probe("renderer", "/health", 1000);
      yield* containers.post("renderer", post("/frame"));
      expect(seen).toEqual([
        "renderer-1 GET /health",
        "renderer-1 POST /frame",
      ]);
    })
  );

  it.effect("an app that opens wakes the fetcher the next link goes to", () =>
    Effect.gen(function* () {
      const { namespace, seen } = fakeNamespace(() => new Response("ok"));
      const env = { LINK_FETCHER: namespace, LINK_FETCHER_INSTANCES: "4" };
      yield* TestClock.adjust(WARM_START_WINDOW_MS);
      yield* wakeLinkFetcher.pipe(Effect.provide(Containers.layer(env)));
      yield* Containers.make(env).post("fetcher", post("/page"));
      expect(seen).toEqual(["fetcher-1 GET /health", "fetcher-1 POST /page"]);
    })
  );

  it.live("post fails as unavailable without the binding", () =>
    Effect.gen(function* () {
      const containers = Containers.make({});
      const failure = yield* Effect.flip(
        containers.post("renderer", post("/pdf"))
      );
      expect(failure.message).toBe("renderer_unavailable:binding_missing");
    })
  );

  it.live("probe answers undefined when the binding is missing or fails", () =>
    Effect.gen(function* () {
      const failing = {
        get: () => ({ fetch: () => Promise.reject(new Error("down")) }),
        idFromName: (name: string) => ({ name }),
      } as unknown as DurableObjectNamespace;
      expect(
        yield* Containers.make({}).probe("renderer", "/health", 1000)
      ).toBeUndefined();
      expect(
        yield* Containers.make({ MEDIA_RENDERER: failing }).probe(
          "renderer",
          "/health",
          1000
        )
      ).toBeUndefined();
    })
  );

  it.live("callers can be given a fake Containers service", () =>
    Effect.gen(function* () {
      const posted: string[] = [];
      const fake = Layer.succeed(Containers, {
        post: (host, request) => {
          posted.push(`${host} ${request.path}`);
          return Effect.succeed(Response.json({ fetched: true }));
        },
        probe: () => Effect.succeed(undefined),
      });
      const response = yield* fetcherJson("/hop", {
        url: "https://example.com",
      }).pipe(Effect.provide(fake));
      expect(yield* Effect.promise(() => response.json())).toEqual({
        fetched: true,
      });
      expect(posted).toEqual(["fetcher /hop"]);
    })
  );
});
