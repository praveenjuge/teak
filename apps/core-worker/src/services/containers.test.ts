import { describe, expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import { CONTAINER_BUSY_STATUS } from "../../container/src/protocol";
import { fetcherJson } from "../media/linkFetcher";
import { Containers } from "./containers";

/** A Container namespace whose instances answer from `answer`, by name. */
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
  test("post tries the next instance while one is busy", async () => {
    const { namespace, seen } = fakeNamespace((name) =>
      name === "fetcher-0"
        ? new Response(null, { status: CONTAINER_BUSY_STATUS })
        : new Response("ok")
    );
    const containers = Containers.make(
      { LINK_FETCHER: namespace, LINK_FETCHER_INSTANCES: "2" },
      () => 0
    );
    const response = await Effect.runPromise(
      containers.post("fetcher", post("/hop"))
    );
    expect(await response.text()).toBe("ok");
    expect(seen).toEqual(["fetcher-0 POST /hop", "fetcher-1 POST /hop"]);
  });

  test("post fails as unavailable without the binding", async () => {
    const containers = Containers.make({});
    const failure = await Effect.runPromise(
      Effect.flip(containers.post("renderer", post("/pdf")))
    );
    expect(failure.message).toBe("renderer_unavailable:binding_missing");
  });

  test("probe answers undefined when the binding is missing or fails", async () => {
    const failing = {
      get: () => ({ fetch: () => Promise.reject(new Error("down")) }),
      idFromName: (name: string) => ({ name }),
    } as unknown as DurableObjectNamespace;
    expect(
      await Effect.runPromise(
        Containers.make({}).probe("renderer", "/health", 1000)
      )
    ).toBeUndefined();
    expect(
      await Effect.runPromise(
        Containers.make({ MEDIA_RENDERER: failing }).probe(
          "renderer",
          "/health",
          1000
        )
      )
    ).toBeUndefined();
  });

  test("callers can be given a fake Containers service", async () => {
    const posted: string[] = [];
    const fake = Layer.succeed(Containers, {
      post: (host, request) => {
        posted.push(`${host} ${request.path}`);
        return Effect.succeed(Response.json({ fetched: true }));
      },
      probe: () => Effect.succeed(undefined),
    });
    const response = await Effect.runPromise(
      fetcherJson("/hop", { url: "https://example.com" }).pipe(
        Effect.provide(fake)
      )
    );
    expect(await response.json()).toEqual({ fetched: true });
    expect(posted).toEqual(["fetcher /hop"]);
  });
});
