import { describe, expect, test } from "bun:test";
import { Effect, Result } from "effect";
import {
  hangUntilAborted,
  jsonResponse,
  socialFetch,
} from "../../../test/socialFetch";
import {
  fetchRemoteJson,
  fetchRemoteText,
  type RemoteFetchDeps,
  remoteJson,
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
