import { describe, expect, it } from "@teak/effect-test";
import { Effect, Layer } from "effect";
import { fetcherJson } from "../media/linkFetcher";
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
