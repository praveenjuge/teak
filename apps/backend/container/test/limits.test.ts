import { test } from "bun:test";
import { connect } from "node:net";
import { Deferred, Effect, Fiber, Schedule } from "effect";
import {
  describe,
  expect,
  it,
  runTest,
} from "../../../../packages/shared/testing/effectTest";
import {
  decodeResult,
  fixture,
  health,
  RENDERER_TIMEOUT_URL,
  RENDERER_URL,
  render,
  rendererEndpoint,
  renderFixture,
} from "./helpers";

const CAP = 100 * 1024 * 1024;

const rawRequest = (head: string) =>
  Effect.callback<string, Error>((resume) => {
    const url = new URL(RENDERER_URL);
    const socket = connect(Number(url.port), url.hostname, () => {
      socket.write(head);
    });
    let response = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      response += chunk;
      if (response.includes("}")) {
        socket.destroy();
        resume(Effect.succeed(response));
      }
    });
    socket.on("error", (error) => resume(Effect.fail(error)));
    return Effect.sync(() => socket.destroy());
  });

const postStream = (body: ReadableStream<Uint8Array>) =>
  Effect.promise(() =>
    fetch(rendererEndpoint("/probe"), { body, method: "POST" })
  );

describe.skipIf(!RENDERER_URL)("renderer limits and hostile input", () => {
  it.live("health answers with the protocol", () =>
    Effect.gen(function* () {
      expect(yield* health()).toEqual({ ok: true, protocol: 1, busy: false });
    })
  );

  it.live("unknown paths are not found", () =>
    Effect.gen(function* () {
      const result = yield* renderFixture("/convert", "h264.mp4");
      expect(result.status).toBe(404);
      expect(result.error?.error).toBe("not_found");
    })
  );

  test.each([
    "/video?frameMax=32",
    "/video?frameMax=abc",
    "/video?scrubFrames=21",
    "/video?scrubMax=1000",
    "/audio?peaks=0",
    "/audio?peaks=1,2,3,4,5",
    "/audio?peaks=45,1001",
    "/audio?whisper=sometimes",
    "/pdf/page?max=5000",
    "/pdf/text?maxPages=0",
    "/pdf/text?maxChars=-1",
  ])("%s is a bad request", (path) =>
    runTest(
      Effect.gen(function* () {
        const result = yield* renderFixture(path, "h264.mp4");
        expect(result.status).toBe(400);
        expect(result.error?.error).toBe("bad_request");
      })
    )
  );

  test.each([
    ["/probe", "truncated.mp4"],
    ["/video", "truncated.mp4"],
    ["/audio", "truncated.mp4"],
    ["/probe", "playlist.m3u8"],
    ["/video", "playlist.m3u8"],
    ["/audio", "playlist.m3u8"],
    ["/probe", "list.ffconcat"],
    ["/video", "list.ffconcat"],
    ["/audio", "list.ffconcat"],
    ["/probe", "sixty-pages.pdf"],
    ["/pdf/page", "garbage.pdf"],
    ["/pdf/text", "garbage.pdf"],
    ["/pdf/page", "h264.mp4"],
    ["/pdf/text", "playlist.m3u8"],
  ])("%s refuses %s as unsupported", (path, name) =>
    runTest(
      Effect.gen(function* () {
        const result = yield* renderFixture(path, name);
        expect(result.status).toBe(415);
        expect(result.error?.error).toBe("unsupported");
        expect(result.error?.message).not.toContain("/work");
      })
    )
  );

  it.live("an empty body is unsupported", () =>
    Effect.gen(function* () {
      const result = yield* render("/probe", new Uint8Array());
      expect(result.status).toBe(415);
    })
  );

  it.live("a declared length over 100 MiB is refused before reading", () =>
    Effect.gen(function* () {
      const url = new URL(RENDERER_URL);
      const response = yield* rawRequest(
        `POST /probe HTTP/1.1\r\nHost: ${url.host}\r\nContent-Length: ${CAP + 1}\r\n\r\n`
      );
      expect(response.startsWith("HTTP/1.1 413")).toBe(true);
      expect(response).toContain('"error":"too_large"');
    })
  );

  it.live("a streamed body over 100 MiB is cut off with 413", () =>
    Effect.gen(function* () {
      const chunk = new Uint8Array(1024 * 1024);
      let sent = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent > CAP) {
            controller.close();
            return;
          }
          controller.enqueue(chunk);
          sent += chunk.byteLength;
        },
      });
      const response = yield* postStream(body);
      const result = yield* decodeResult(response);
      expect(result.status).toBe(413);
      expect(result.error?.error).toBe("too_large");
      expect((yield* health()).busy).toBe(false);
    })
  );

  it.live("a second job while one runs is turned away as busy", () =>
    Effect.gen(function* () {
      const bytes = yield* fixture("h264.mp4");
      const gate = yield* Deferred.make<void>();
      const body = new ReadableStream<Uint8Array>({
        start: (controller) =>
          runTest(
            Effect.gen(function* () {
              controller.enqueue(bytes.subarray(0, 1024));
              yield* Deferred.await(gate);
              controller.enqueue(bytes.subarray(1024));
              controller.close();
            })
          ),
      });
      const first = yield* Effect.forkChild(postStream(body), {
        startImmediately: true,
      });

      yield* health().pipe(
        Effect.repeat({
          schedule: Schedule.spaced("20 millis"),
          until: ({ busy }) => busy,
        }),
        Effect.timeout("5 seconds")
      );
      const second = yield* renderFixture("/probe", "h264.mp4");
      expect(second.status).toBe(503);
      expect(second.error?.error).toBe("busy");

      yield* Deferred.succeed(gate, undefined);
      const result = yield* decodeResult(yield* Fiber.join(first));
      expect(result.status).toBe(200);
      expect(result.manifest?.facts?.videoCodec).toBe("h264");
      expect((yield* health()).busy).toBe(false);
    })
  );
});

describe.skipIf(!RENDERER_TIMEOUT_URL)("renderer wall clock", () => {
  test.each(["/probe", "/video", "/audio", "/pdf/text"])(
    "%s answers 422 when the job runs out of time",
    (path) =>
      runTest(
        Effect.gen(function* () {
          const name = path.startsWith("/pdf") ? "sixty-pages.pdf" : "h264.mp4";
          const result = yield* renderFixture(path, name, RENDERER_TIMEOUT_URL);
          expect(result.status).toBe(422);
          expect(result.error?.error).toBe("timeout");
          expect((yield* health(RENDERER_TIMEOUT_URL)).busy).toBe(false);
        })
      )
  );
});
