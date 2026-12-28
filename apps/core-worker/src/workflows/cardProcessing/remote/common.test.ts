import { describe, expect } from "bun:test";
import { it } from "@teak/shared/testing/effectTest";
import { Effect, Result, Schema } from "effect";
import {
  hangUntilAborted,
  jsonResponse,
  socialFetch,
} from "../../../test/socialFetch";
import {
  looseField,
  type RemoteFetchDeps,
  type RemoteJsonError,
  remoteFailureStatus,
  remoteJson,
  remoteJsonAs,
  remoteText,
} from "./common";

const URL = "https://example.com/data.json";
const TEXT = { accept: "text/plain" } as const;

const outcome = (deps: RemoteFetchDeps, maxBytes?: number) =>
  Effect.gen(function* () {
    const result = yield* Effect.result(remoteJson(URL, deps, { maxBytes }));
    return Result.isSuccess(result) ? "ok" : result.failure._tag;
  });

const streamOf = (chunks: string[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(new TextEncoder().encode(chunk));
      }
      controller.close();
    },
  });

describe("remoteText and remoteJson", () => {
  it.live("stop asking a host that keeps failing, for a while", () =>
    Effect.gen(function* () {
      const url = "https://busy.remote.test/data.json";
      const busy = socialFetch(() => new Response("busy", { status: 503 }));
      const failures: string[] = [];
      for (let i = 0; i < 6; i++) {
        const result = yield* Effect.result(remoteText(url, busy.deps, TEXT));
        failures.push(Result.isSuccess(result) ? "ok" : result.failure._tag);
      }
      expect(failures).toEqual([
        ...new Array(5).fill("RemoteRefused"),
        "RemoteHostPaused",
      ]);
      expect(busy.requests).toHaveLength(5);
    })
  );

  it.live("answer the text and status of a 2xx", () =>
    Effect.gen(function* () {
      const { deps } = socialFetch(
        () => new Response("hello", { status: 200 })
      );
      expect(yield* remoteText(URL, deps, TEXT)).toEqual({
        status: 200,
        text: "hello",
      });
    })
  );

  it.live("fail with each reason a lookup can fail", () =>
    Effect.gen(function* () {
      const refused = socialFetch(() => new Response("no", { status: 403 }));
      expect(yield* outcome(refused.deps)).toBe("RemoteRefused");

      const declared = socialFetch(() =>
        jsonResponse({}, { headers: { "content-length": "999" } })
      );
      expect(yield* outcome(declared.deps, 10)).toBe("RemoteTooLarge");

      const streamed = socialFetch(
        () => new Response(streamOf(["0123456789", "0123456789"]))
      );
      expect(yield* outcome(streamed.deps, 15)).toBe("RemoteTooLarge");

      const blocked = socialFetch(() => jsonResponse({}), {
        addresses: ["10.0.0.1"],
      });
      expect(yield* outcome(blocked.deps)).toBe("RemoteBlocked");

      const reset = socialFetch(() =>
        Promise.reject(new Error("socket hang up"))
      );
      expect(yield* outcome(reset.deps)).toBe("RemoteUnreachable");

      const slow = socialFetch((_url, init) => hangUntilAborted(init));
      expect(yield* outcome({ ...slow.deps, timeoutMs: 20 })).toBe(
        "RemoteTimedOut"
      );

      const html = socialFetch(() => new Response("<html>", { status: 200 }));
      expect(yield* outcome(html.deps)).toBe("RemoteBadJson");
    })
  );

  it.live(
    "send Teakbot's user agent and the accept header, but no trace headers",
    () =>
      Effect.gen(function* () {
        let sent: Headers | undefined;
        const { deps } = socialFetch((_url, init) => {
          sent = new Headers(init.headers);
          return new Response("hello");
        });
        yield* remoteText(URL, deps, {
          ...TEXT,
          headers: { "x-extra": "1" },
        }).pipe(Effect.withSpan("caller"));
        expect(sent?.get("user-agent")).toContain("TeakBot");
        expect(sent?.get("accept")).toBe("text/plain");
        expect(sent?.get("x-extra")).toBe("1");
        expect(sent?.has("traceparent")).toBe(false);
        expect(sent?.has("b3")).toBe(false);
      })
  );

  it.live("an answer turned away is never read", () =>
    Effect.gen(function* () {
      let cancelled = false;
      const body = new ReadableStream({
        cancel() {
          cancelled = true;
        },
      });
      const { deps } = socialFetch(() => new Response(body, { status: 500 }));
      expect(yield* outcome(deps)).toBe("RemoteRefused");
      expect(cancelled).toBe(true);
    })
  );

  it.live("a timeout aborts the request it was waiting on", () =>
    Effect.gen(function* () {
      let aborted = false;
      const slow = socialFetch((_url, init) => {
        init.signal?.addEventListener("abort", () => {
          aborted = true;
        });
        return hangUntilAborted(init);
      });
      yield* Effect.result(
        remoteText(URL, { ...slow.deps, timeoutMs: 20 }, TEXT)
      );
      expect(aborted).toBe(true);
    })
  );
});

describe("the status a failed fetch stands for", () => {
  const statusOf = <A>(fetched: Effect.Effect<A, RemoteJsonError>) =>
    Effect.map(Effect.flip(fetched), remoteFailureStatus);

  it.live("the site's when it answered and was turned away", () =>
    Effect.gen(function* () {
      const refused = socialFetch(() => new Response("no", { status: 429 }));
      expect(yield* statusOf(remoteText(URL, refused.deps, TEXT))).toBe(429);
      const declared = socialFetch(() =>
        jsonResponse({}, { headers: { "content-length": "999" } })
      );
      expect(
        yield* statusOf(remoteJson(URL, declared.deps, { maxBytes: 10 }))
      ).toBe(200);
      const html = socialFetch(() => new Response("<html>", { status: 200 }));
      expect(yield* statusOf(remoteJson(URL, html.deps))).toBe(200);
    })
  );

  it.live("0 when no answer was usable", () =>
    Effect.gen(function* () {
      const streamed = socialFetch(
        () => new Response(streamOf(["0123456789", "0123456789"]))
      );
      expect(
        yield* statusOf(
          remoteText(URL, streamed.deps, { ...TEXT, maxBytes: 15 })
        )
      ).toBe(0);
      const slow = socialFetch((_url, init) => hangUntilAborted(init));
      expect(
        yield* statusOf(remoteJson(URL, { ...slow.deps, timeoutMs: 20 }))
      ).toBe(0);
      const blocked = socialFetch(() => jsonResponse({}), {
        addresses: ["127.0.0.1"],
      });
      expect(yield* statusOf(remoteJson(URL, blocked.deps))).toBe(0);
    })
  );

  it.live("the parsed JSON on success", () =>
    Effect.gen(function* () {
      const { deps } = socialFetch(() => jsonResponse({ ok: true }));
      expect(yield* remoteJson(URL, deps)).toEqual({
        data: { ok: true },
        status: 200,
      });
    })
  );
});

describe("remoteJsonAs", () => {
  const Summary = Schema.Struct({
    title: Schema.String,
    extract: looseField(Schema.String),
  });
  const decode = (body: unknown) =>
    Effect.gen(function* () {
      const { deps } = socialFetch(() => jsonResponse(body));
      const result = yield* Effect.result(remoteJsonAs(Summary, URL, deps));
      return Result.isSuccess(result)
        ? result.success.data
        : result.failure._tag;
    });

  it.live(
    "answers the decoded value, dropping loose fields of the wrong kind",
    () =>
      Effect.gen(function* () {
        expect(yield* decode({ title: "Teak", extract: "A tree" })).toEqual({
          title: "Teak",
          extract: "A tree",
        });
        expect(yield* decode({ title: "Teak", extract: 42 })).toEqual({
          title: "Teak",
        });
      })
  );

  it.live("fails as RemoteBadShape when a field it needs is missing", () =>
    Effect.gen(function* () {
      expect(yield* decode({ extract: "A tree" })).toBe("RemoteBadShape");
      expect(yield* decode([1, 2])).toBe("RemoteBadShape");
    })
  );
});
