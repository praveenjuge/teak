import { describe, expect, test } from "bun:test";
import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { it, runTest } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { RENDERER_MAX_INPUT_BYTES } from "../../container/src/protocol";
import { OpFailure } from "../ops/opFailure";
import { failed } from "../test/effects";
import { JPEG_BYTES, rendererResponse } from "../test/testsupport";
import { ContainerCallFailed, RendererUnavailable } from "./containerPool";
import { RendererDeclined, renderer, rendererOutputs } from "./rendererClient";

const frameSpec = {
  frame: { kind: "jpeg" as const, maxBytes: 100, required: true },
  scrub: { kind: "jpeg" as const, maxBytes: 100, required: false },
};

const withManifest = (manifest: unknown, body: Uint8Array) =>
  new Response(body, {
    headers: { "x-teak-manifest": JSON.stringify(manifest) },
  });

test("the renderer takes every file the Worker may send it", () => {
  expect(RENDERER_MAX_INPUT_BYTES).toBe(FILES_UPLOAD_MAX_BYTES);
});

describe("renderer outputs", () => {
  it.live("splits the body into the parts the manifest lists", () =>
    Effect.gen(function* () {
      const result = yield* rendererOutputs(
        rendererResponse({ facts: { format: "mp4" } }, [
          { bytes: JPEG_BYTES, name: "frame", type: "image/jpeg" },
          { bytes: JPEG_BYTES, name: "scrub", type: "image/jpeg" },
        ]),
        frameSpec
      );
      expect(result.manifest.facts).toEqual({ format: "mp4" });
      expect(result.parts.get("frame")).toEqual(JPEG_BYTES);
      expect(result.parts.get("scrub")).toEqual(JPEG_BYTES);
    })
  );

  const part = (name: string, length: number) => ({
    length,
    name,
    type: "image/jpeg",
  });

  test.each([
    [
      "a body shorter than the manifest",
      { facts: null, parts: [part("frame", 10)], protocol: 1 },
      JPEG_BYTES,
    ],
    [
      "an unexpected part",
      { facts: null, parts: [part("other", 7)], protocol: 1 },
      JPEG_BYTES,
    ],
    [
      "a part over its size cap",
      { facts: null, parts: [part("frame", 101)], protocol: 1 },
      new Uint8Array(101).fill(0xff),
    ],
    [
      "bytes that are not a JPEG",
      { facts: null, parts: [part("frame", 3)], protocol: 1 },
      new Uint8Array([1, 2, 3]),
    ],
  ])("refuses %s", (_name, manifest, body) =>
    runTest(
      Effect.gen(function* () {
        expect(
          yield* failed(
            rendererOutputs(withManifest(manifest, body), frameSpec)
          )
        ).toBeInstanceOf(RendererUnavailable);
      })
    )
  );
});

describe("renderer calls", () => {
  const namespaceAnswering = (
    ...answers: (Response | Error | ((request: Request) => Response))[]
  ) => {
    const seen: string[] = [];
    const namespace = {
      get: (id: string) => ({
        fetch: (request: Request) => {
          seen.push(id);
          const answer = answers.shift();
          if (answer instanceof Error) {
            return Promise.reject(answer);
          }
          if (typeof answer === "function") {
            return Promise.resolve(answer(request));
          }
          return Promise.resolve(answer ?? new Response(null, { status: 500 }));
        },
      }),
      idFromName: (name: string) => name,
    } as unknown as DurableObjectNamespace;
    return { namespace, seen };
  };

  const job = (size = 3) => ({
    openSource: Effect.sync(() => ({
      body: new Blob([JPEG_BYTES]).stream(),
      size,
    })),
    outputs: frameSpec,
    path: "/frame",
    timeoutMs: 1000,
  });

  const status = (code: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status: code,
    });

  it.live("answers RENDERER_UNAVAILABLE without a binding", () =>
    Effect.gen(function* () {
      const error = yield* failed(renderer({}, job()));
      expect(error).toBeInstanceOf(RendererUnavailable);
      expect((error as RendererUnavailable).reason).toBe("binding_missing");
    })
  );

  it.live("tries the next instance when one is busy", () =>
    Effect.gen(function* () {
      const { namespace, seen } = namespaceAnswering(
        status(429, { error: "busy" }),
        rendererResponse({ facts: null }, [
          { bytes: JPEG_BYTES, name: "frame", type: "image/jpeg" },
        ])
      );
      const result = yield* renderer(
        { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "2" },
        job(),
        Effect.succeed(0)
      );
      expect(result.parts.get("frame")).toEqual(JPEG_BYTES);
      expect(seen).toEqual(["renderer-0", "renderer-1"]);
    })
  );

  it.live("names the last busy reason once every instance is busy", () =>
    Effect.gen(function* () {
      const { namespace } = namespaceAnswering(
        status(429, { error: "busy" }),
        status(429, { error: "warming" })
      );
      const error = yield* failed(
        renderer(
          { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "2" },
          job()
        )
      );
      expect((error as RendererUnavailable).reason).toBe("warming");
    })
  );

  it.live("answers a timed-out request as RENDERER_UNAVAILABLE timeout", () =>
    Effect.gen(function* () {
      const timeout = Object.assign(new Error("timed out"), {
        name: "TimeoutError",
      });
      const { namespace } = namespaceAnswering(timeout);
      const error = yield* failed(
        renderer(
          { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
          job()
        )
      );
      expect((error as RendererUnavailable).reason).toBe("timeout");
      expect((error as OpFailure).answer.code).toBe("RENDERER_UNAVAILABLE");
    })
  );

  test.each([
    [413, "source_too_large"],
    [415, "renderer_declined"],
    [422, "renderer_declined"],
  ])("answers renderer status %i as %s", (code, expected) =>
    runTest(
      Effect.gen(function* () {
        const { namespace } = namespaceAnswering(status(code, { error: "x" }));
        const error = yield* failed(
          renderer(
            { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
            job()
          )
        );
        expect((error as OpFailure).code).toBe(expected);
      })
    )
  );

  it.live("declined keeps the renderer's reason", () =>
    Effect.gen(function* () {
      const { namespace } = namespaceAnswering(
        status(415, { error: "codec", message: "av1" })
      );
      const error = yield* failed(
        renderer(
          { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
          job()
        )
      );
      expect(error).toBeInstanceOf(RendererDeclined);
      expect((error as RendererDeclined).reason).toBe("codec:av1");
    })
  );

  it.live("throws a bad request as a plain error, as before", () =>
    Effect.gen(function* () {
      const { namespace } = namespaceAnswering(status(400, { error: "nope" }));
      const error = yield* failed(
        renderer(
          { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
          job()
        )
      );
      expect(error).not.toBeInstanceOf(OpFailure);
      expect((error as Error).message).toBe("renderer_bad_request:nope");
    })
  );

  it.live("refuses a source over the upload cap before calling", () =>
    Effect.gen(function* () {
      const { namespace, seen } = namespaceAnswering();
      const error = yield* failed(
        renderer(
          { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
          job(FILES_UPLOAD_MAX_BYTES + 1)
        )
      );
      expect((error as OpFailure).code).toBe("source_too_large");
      expect(seen).toEqual([]);
    })
  );

  it.live("throws a source that fails to open as it failed", () =>
    Effect.gen(function* () {
      const broken = new Error("r2 down");
      const { namespace } = namespaceAnswering();
      const error = yield* failed(
        renderer(
          { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
          {
            ...job(),
            openSource: Effect.fail(new ContainerCallFailed({ cause: broken })),
          }
        )
      );
      expect(error).toBe(broken);
    })
  );
});
