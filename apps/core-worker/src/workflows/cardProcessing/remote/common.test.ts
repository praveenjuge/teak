import { describe, expect, test } from "bun:test";
import { Effect, Result, Schema } from "effect";
import {
  hangUntilAborted,
  jsonResponse,
  socialFetch,
} from "../../../test/socialFetch";
import {
  fetchRemoteJson,
  fetchRemoteText,
  looseField,
  type RemoteFetchDeps,
  remoteJson,
  remoteJsonAs,
  remoteText,
} from "./common";

const URL = "https://example.com/data.json";
const TEXT = { accept: "text/plain" } as const;

/** The tag remoteJson fails with, or "ok". */
const outcome = async (deps: RemoteFetchDeps, maxBytes?: number) => {
  const result = await Effect.runPromise(
    Effect.result(remoteJson(URL, deps, { maxBytes }))
  );
  return Result.isSuccess(result) ? "ok" : result.failure._tag;
};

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
  test("stop asking a host that keeps failing, for a while", async () => {
    const url = "https://busy.remote.test/data.json";
    const busy = socialFetch(() => new Response("busy", { status: 503 }));
    const failures: string[] = [];
    for (let i = 0; i < 6; i++) {
      const result = await Effect.runPromise(
        Effect.result(remoteText(url, busy.deps, TEXT))
      );
      failures.push(Result.isSuccess(result) ? "ok" : result.failure._tag);
    }
    expect(failures).toEqual([
      ...new Array(5).fill("RemoteRefused"),
      "RemoteHostPaused",
    ]);
    expect(busy.requests).toHaveLength(5);
  });

  test("answer the text and status of a 2xx", async () => {
    const { deps } = socialFetch(() => new Response("hello", { status: 200 }));
    expect(await Effect.runPromise(remoteText(URL, deps, TEXT))).toEqual({
      status: 200,
      text: "hello",
    });
  });

  test("fail with each reason a lookup can fail", async () => {
    const refused = socialFetch(() => new Response("no", { status: 403 }));
    expect(await outcome(refused.deps)).toBe("RemoteRefused");

    const declared = socialFetch(() =>
      jsonResponse({}, { headers: { "content-length": "999" } })
    );
    expect(await outcome(declared.deps, 10)).toBe("RemoteTooLarge");

    const streamed = socialFetch(
      () => new Response(streamOf(["0123456789", "0123456789"]))
    );
    expect(await outcome(streamed.deps, 15)).toBe("RemoteTooLarge");

    const blocked = socialFetch(() => jsonResponse({}), {
      addresses: ["10.0.0.1"],
    });
    expect(await outcome(blocked.deps)).toBe("RemoteBlocked");

    const reset = socialFetch(() =>
      Promise.reject(new Error("socket hang up"))
    );
    expect(await outcome(reset.deps)).toBe("RemoteUnreachable");

    const slow = socialFetch((_url, init) => hangUntilAborted(init));
    expect(await outcome({ ...slow.deps, timeoutMs: 20 })).toBe(
      "RemoteTimedOut"
    );

    const html = socialFetch(() => new Response("<html>", { status: 200 }));
    expect(await outcome(html.deps)).toBe("RemoteBadJson");
  });

  test("send Teakbot's user agent and the accept header, but no trace headers", async () => {
    let sent: Headers | undefined;
    const { deps } = socialFetch((_url, init) => {
      sent = new Headers(init.headers);
      return new Response("hello");
    });
    await Effect.runPromise(
      remoteText(URL, deps, { ...TEXT, headers: { "x-extra": "1" } }).pipe(
        Effect.withSpan("caller")
      )
    );
    expect(sent?.get("user-agent")).toContain("TeakBot");
    expect(sent?.get("accept")).toBe("text/plain");
    expect(sent?.get("x-extra")).toBe("1");
    expect(sent?.has("traceparent")).toBe(false);
    expect(sent?.has("b3")).toBe(false);
  });

  test("an answer turned away is never read", async () => {
    let cancelled = false;
    const body = new ReadableStream({
      cancel() {
        cancelled = true;
      },
    });
    const { deps } = socialFetch(() => new Response(body, { status: 500 }));
    expect(await outcome(deps)).toBe("RemoteRefused");
    expect(cancelled).toBe(true);
  });

  test("a timeout aborts the request it was waiting on", async () => {
    let aborted = false;
    const slow = socialFetch((_url, init) => {
      init.signal?.addEventListener("abort", () => {
        aborted = true;
      });
      return hangUntilAborted(init);
    });
    await Effect.runPromise(
      Effect.result(remoteText(URL, { ...slow.deps, timeoutMs: 20 }, TEXT))
    );
    expect(aborted).toBe(true);
  });
});

describe("fetchRemoteText and fetchRemoteJson keep their answers", () => {
  test("the site's status when it answered and was turned away", async () => {
    const refused = socialFetch(() => new Response("no", { status: 429 }));
    expect(await fetchRemoteText(URL, refused.deps, TEXT)).toEqual({
      status: 429,
      text: null,
    });
    const declared = socialFetch(() =>
      jsonResponse({}, { headers: { "content-length": "999" } })
    );
    expect(await fetchRemoteJson(URL, declared.deps, { maxBytes: 10 })).toEqual(
      { data: null, status: 200 }
    );
    const html = socialFetch(() => new Response("<html>", { status: 200 }));
    expect(await fetchRemoteJson(URL, html.deps)).toEqual({
      data: null,
      status: 200,
    });
  });

  test("status 0 when no answer was usable", async () => {
    const streamed = socialFetch(
      () => new Response(streamOf(["0123456789", "0123456789"]))
    );
    expect(
      await fetchRemoteText(URL, streamed.deps, { ...TEXT, maxBytes: 15 })
    ).toEqual({ status: 0, text: null });
    const slow = socialFetch((_url, init) => hangUntilAborted(init));
    expect(await fetchRemoteJson(URL, { ...slow.deps, timeoutMs: 20 })).toEqual(
      { data: null, status: 0 }
    );
    const blocked = socialFetch(() => jsonResponse({}), {
      addresses: ["127.0.0.1"],
    });
    expect(await fetchRemoteJson(URL, blocked.deps)).toEqual({
      data: null,
      status: 0,
    });
  });

  test("the parsed JSON on success", async () => {
    const { deps } = socialFetch(() => jsonResponse({ ok: true }));
    expect(await fetchRemoteJson(URL, deps)).toEqual({
      data: { ok: true },
      status: 200,
    });
  });
});

describe("remoteJsonAs", () => {
  const Summary = Schema.Struct({
    title: Schema.String,
    extract: looseField(Schema.String),
  });
  const decode = async (body: unknown) => {
    const { deps } = socialFetch(() => jsonResponse(body));
    const result = await Effect.runPromise(
      Effect.result(remoteJsonAs(Summary, URL, deps))
    );
    return Result.isSuccess(result) ? result.success.data : result.failure._tag;
  };

  test("answers the decoded value, dropping loose fields of the wrong kind", async () => {
    expect(await decode({ title: "Teak", extract: "A tree" })).toEqual({
      title: "Teak",
      extract: "A tree",
    });
    expect(await decode({ title: "Teak", extract: 42 })).toEqual({
      title: "Teak",
    });
  });

  test("fails as RemoteBadShape when a field it needs is missing", async () => {
    expect(await decode({ extract: "A tree" })).toBe("RemoteBadShape");
    expect(await decode([1, 2])).toBe("RemoteBadShape");
  });
});
