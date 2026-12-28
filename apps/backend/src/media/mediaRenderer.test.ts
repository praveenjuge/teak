import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { CONTAINER_BUSY_STATUS } from "../../container/src/protocol";
import {
  INSTANCE_BUSY_STATUS,
  MediaRenderer,
  RENDERER_INACTIVITY_TIMEOUT_MS,
  type RendererContainer,
} from "./mediaRenderer";

const fakeContainer = (
  serve: (request: Request) => Response | Promise<Response>
) => {
  const events: unknown[] = [];
  let running = false;
  let healthChecks = 0;
  const container: RendererContainer = {
    getTcpPort: (port) => ({
      fetch: (request) =>
        Effect.runPromise(
          Effect.gen(function* () {
            const url = new URL(request.url);
            if (url.pathname === "/health") {
              healthChecks += 1;
              if (healthChecks === 1) {
                throw new Error("connection refused");
              }
              return Response.json({ busy: false, ok: true, protocol: 1 });
            }
            events.push({ path: `${url.pathname}${url.search}`, port });
            return yield* Effect.promise(() => Promise.resolve(serve(request)));
          })
        ),
    }),
    monitor: () => new Promise<void>(() => undefined),
    get running() {
      return running;
    },
    setInactivityTimeout: (ms) => {
      events.push({ inactivityTimeout: ms });
      return Promise.resolve();
    },
    start: (options) => {
      events.push({ start: options });
      running = true;
    },
  };
  const state = {
    blockConcurrencyWhile: <T>(callback: () => Promise<T>) => callback(),
    container,
  };
  return { events, state };
};

describe("MediaRenderer", () => {
  it.live(
    "starts the Container offline, waits for health, then forwards the job",
    () =>
      Effect.gen(function* () {
        const { events, state } = fakeContainer((request) =>
          Effect.runPromise(
            Effect.gen(function* () {
              return new Response(
                `got ${(yield* Effect.promise(() => request.arrayBuffer())).byteLength} bytes`
              );
            })
          )
        );
        const renderer = new MediaRenderer(state);
        const response = yield* Effect.promise(() =>
          renderer.fetch(
            new Request("http://renderer/video?frameMax=1600", {
              body: new Uint8Array(5),
              method: "POST",
            })
          )
        );
        expect(yield* Effect.promise(() => response.text())).toBe(
          "got 5 bytes"
        );
        expect(events).toEqual([
          { start: { enableInternet: false } },
          { inactivityTimeout: RENDERER_INACTIVITY_TIMEOUT_MS },
          { path: "/video?frameMax=1600", port: 8080 },
        ]);
      })
  );

  // A busy instance is routine, so it never answers a 5xx: Cloudflare
  // reports those as errors.
  it.live("answers busy when the Container drops the request", () =>
    Effect.gen(function* () {
      const { state } = fakeContainer(() => {
        throw new Error("container exited");
      });
      const response = yield* Effect.promise(() =>
        new MediaRenderer(state).fetch(
          new Request("http://renderer/probe", { method: "POST" })
        )
      );
      expect(response.status).toBe(INSTANCE_BUSY_STATUS);
    })
  );

  it.live(
    "passes the Container's busy answer on as busy, with its reason",
    () =>
      Effect.gen(function* () {
        const { state } = fakeContainer(() =>
          Response.json({ error: "busy" }, { status: CONTAINER_BUSY_STATUS })
        );
        const response = yield* Effect.promise(() =>
          new MediaRenderer(state).fetch(
            new Request("http://renderer/probe", { method: "POST" })
          )
        );
        expect(response.status).toBe(INSTANCE_BUSY_STATUS);
        expect(yield* Effect.promise(() => response.json())).toEqual({
          error: "busy",
        });
      })
  );
});

it.live(
  "a disconnected caller leaves the shared startup available to the next job",
  () =>
    Effect.gen(function* () {
      const { state, events } = fakeContainer(() => new Response("ok"));
      const renderer = new MediaRenderer(state);
      const controller = new AbortController();
      const first = renderer.fetch(
        new Request("http://renderer/first", { signal: controller.signal })
      );
      const second = renderer.fetch(new Request("http://renderer/second"));
      controller.abort();
      const firstResult = yield* Effect.promise(() =>
        Promise.allSettled([first])
      );
      expect(firstResult[0]?.status).toBe("rejected");
      expect(
        yield* Effect.flatMap(
          Effect.promise(() => second),
          (response) => Effect.promise(() => response.text())
        )
      ).toBe("ok");
      expect(events).toEqual([
        { start: { enableInternet: false } },
        { inactivityTimeout: RENDERER_INACTIVITY_TIMEOUT_MS },
        { path: "/second", port: 8080 },
      ]);
    })
);
