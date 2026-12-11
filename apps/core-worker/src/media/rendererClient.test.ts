import { describe, expect, test } from "bun:test";
import { FILES_UPLOAD_MAX_BYTES } from "@teak/shared/files/storage";
import { RENDERER_MAX_INPUT_BYTES } from "../../container/src/protocol";
import { OpFailure } from "../opFailure";
import { JPEG_BYTES, rendererResponse } from "../test/testsupport";
import { RendererUnavailable } from "./containerPool";
import {
  callRenderer,
  RendererDeclined,
  readRendererOutputs,
} from "./rendererClient";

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
  test("splits the body into the parts the manifest lists", async () => {
    const result = await readRendererOutputs(
      rendererResponse({ facts: { format: "mp4" } }, [
        { bytes: JPEG_BYTES, name: "frame", type: "image/jpeg" },
        { bytes: JPEG_BYTES, name: "scrub", type: "image/jpeg" },
      ]),
      frameSpec
    );
    expect(result.manifest.facts).toEqual({ format: "mp4" });
    expect(result.parts.get("frame")).toEqual(JPEG_BYTES);
    expect(result.parts.get("scrub")).toEqual(JPEG_BYTES);
  });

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
  ])("refuses %s", async (_name, manifest, body) => {
    await expect(
      readRendererOutputs(withManifest(manifest, body), frameSpec)
    ).rejects.toBeInstanceOf(RendererUnavailable);
  });
});

describe("renderer calls", () => {
  const namespaceAnswering = (
    ...answers: Array<Response | Error | ((request: Request) => Response)>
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
    openSource: () =>
      Promise.resolve({ body: new Blob([JPEG_BYTES]).stream(), size }),
    outputs: frameSpec,
    path: "/frame",
    timeoutMs: 1000,
  });

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => {
        throw new Error("expected a failure");
      },
      (error: unknown) => error
    );

  const status = (code: number, body?: unknown) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status: code,
    });

  test("answers RENDERER_UNAVAILABLE without a binding", async () => {
    const error = await failure(callRenderer({}, job()));
    expect(error).toBeInstanceOf(RendererUnavailable);
    expect((error as RendererUnavailable).reason).toBe("binding_missing");
  });

  test("tries the next instance when one is busy", async () => {
    const { namespace, seen } = namespaceAnswering(
      status(503, { error: "busy" }),
      rendererResponse({ facts: null }, [
        { bytes: JPEG_BYTES, name: "frame", type: "image/jpeg" },
      ])
    );
    const result = await callRenderer(
      { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "2" },
      job(),
      () => 0
    );
    expect(result.parts.get("frame")).toEqual(JPEG_BYTES);
    expect(seen).toEqual(["renderer-0", "renderer-1"]);
  });

  test("names the last busy reason once every instance is busy", async () => {
    const { namespace } = namespaceAnswering(
      status(503, { error: "busy" }),
      status(503, { error: "warming" })
    );
    const error = await failure(
      callRenderer(
        { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "2" },
        job()
      )
    );
    expect((error as RendererUnavailable).reason).toBe("warming");
  });

  test("answers a timed-out request as RENDERER_UNAVAILABLE timeout", async () => {
    const timeout = Object.assign(new Error("timed out"), {
      name: "TimeoutError",
    });
    const { namespace } = namespaceAnswering(timeout);
    const error = await failure(
      callRenderer(
        { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
        job()
      )
    );
    expect((error as RendererUnavailable).reason).toBe("timeout");
    expect((error as OpFailure).answer.code).toBe("RENDERER_UNAVAILABLE");
  });

  test.each([
    [413, "source_too_large"],
    [415, "renderer_declined"],
    [422, "renderer_declined"],
  ])("answers renderer status %i as %s", async (code, expected) => {
    const { namespace } = namespaceAnswering(status(code, { error: "x" }));
    const error = await failure(
      callRenderer(
        { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
        job()
      )
    );
    expect((error as OpFailure).code).toBe(expected);
  });

  test("declined keeps the renderer's reason", async () => {
    const { namespace } = namespaceAnswering(
      status(415, { error: "codec", message: "av1" })
    );
    const error = await failure(
      callRenderer(
        { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
        job()
      )
    );
    expect(error).toBeInstanceOf(RendererDeclined);
    expect((error as RendererDeclined).reason).toBe("codec:av1");
  });

  test("throws a bad request as a plain error, as before", async () => {
    const { namespace } = namespaceAnswering(status(400, { error: "nope" }));
    const error = await failure(
      callRenderer(
        { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
        job()
      )
    );
    expect(error).not.toBeInstanceOf(OpFailure);
    expect((error as Error).message).toBe("renderer_bad_request:nope");
  });

  test("refuses a source over the upload cap before calling", async () => {
    const { namespace, seen } = namespaceAnswering();
    const error = await failure(
      callRenderer(
        { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
        job(FILES_UPLOAD_MAX_BYTES + 1)
      )
    );
    expect((error as OpFailure).code).toBe("source_too_large");
    expect(seen).toEqual([]);
  });

  test("throws a source that fails to open as it failed", async () => {
    const broken = new Error("r2 down");
    const { namespace } = namespaceAnswering();
    const error = await failure(
      callRenderer(
        { MEDIA_RENDERER: namespace, MEDIA_RENDERER_INSTANCES: "1" },
        { ...job(), openSource: () => Promise.reject(broken) }
      )
    );
    expect(error).toBe(broken);
  });
});
