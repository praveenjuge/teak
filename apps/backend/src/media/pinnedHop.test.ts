import { SsrfError } from "@teak/shared/files/ssrf";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { createDohResolver } from "../http/dns";
import { safeFetchEffect } from "../http/safeFetch";
import { createContainerNetwork } from "../test/cardProcessingKit";
import { dohServer } from "../test/dohServer";
import { failed } from "../test/effects";
import {
  createContainerPinnedFetch,
  createContainerStreamingFetch,
} from "./pinnedHop";

const safeFetch = (...args: Parameters<typeof safeFetchEffect>) =>
  safeFetchEffect(...args);

const PUBLIC = "93.184.216.34";

describe("safeFetch through the link fetcher", () => {
  it.live("pins each hop to the checked addresses and returns the page", () =>
    Effect.gen(function* () {
      const network = createContainerNetwork(() => Response.json({ ok: true }));
      const { fetcher } = dohServer({ "api.example": { A: [PUBLIC] } });
      const { response } = yield* safeFetch(
        "https://api.example/post.json",
        createDohResolver(fetcher),
        { headers: { accept: "application/json", cookie: "dropped" } },
        createContainerPinnedFetch(network.env)
      );
      expect(response.status).toBe(200);
      expect(yield* Effect.promise(() => response.json())).toEqual({
        ok: true,
      });
      expect(network.requests).toEqual([
        { addresses: [PUBLIC], url: "https://api.example/post.json" },
      ]);
    })
  );

  it.live("never follows a redirect to a private host", () =>
    Effect.gen(function* () {
      const network = createContainerNetwork((url) =>
        url.startsWith("https://api.example/")
          ? Response.redirect("https://internal.example/admin", 302)
          : Response.json({ secret: true })
      );
      const { fetcher } = dohServer({
        "api.example": { A: [PUBLIC] },
        "internal.example": { A: ["10.0.0.7"] },
      });
      expect(
        yield* failed(
          safeFetch(
            "https://api.example/post.json",
            createDohResolver(fetcher),
            {},
            createContainerPinnedFetch(network.env)
          )
        )
      ).toBeInstanceOf(SsrfError);
      expect(network.requests.map((request) => request.url)).toEqual([
        "https://api.example/post.json",
      ]);
    })
  );

  it.live(
    "the Container refuses a private address whatever the Worker sends",
    () =>
      Effect.gen(function* () {
        const network = createContainerNetwork(() => new Response("secret"));
        expect(
          yield* failed(
            Effect.promise(() =>
              createContainerPinnedFetch(network.env)(
                "https://looks-fine.example/",
                ["169.254.169.254"],
                {}
              )
            )
          )
        ).toBeInstanceOf(SsrfError);
        expect(network.requests).toEqual([]);
      })
  );

  it.live(
    "a streaming fetch brings back a body past a buffered hop's cap",
    () =>
      Effect.gen(function* () {
        const audio = new Uint8Array(6 * 1024 * 1024).fill(7);
        const network = createContainerNetwork(
          () =>
            new Response(audio, { headers: { "content-type": "audio/mpeg" } })
        );
        const options = { maxBytes: 100 * 1024 * 1024, timeoutMs: 60_000 };
        const response = yield* Effect.promise(() =>
          createContainerStreamingFetch(network.env, options)(
            "https://cdn.example/episode.mp3",
            [PUBLIC],
            {}
          )
        );
        expect(response.headers.get("content-type")).toBe("audio/mpeg");
        expect(
          (yield* Effect.promise(() => response.arrayBuffer())).byteLength
        ).toBe(audio.byteLength);

        const buffered = yield* Effect.promise(() =>
          createContainerPinnedFetch(network.env)(
            "https://cdn.example/episode.mp3",
            [PUBLIC],
            {}
          )
        );
        expect(
          (yield* Effect.promise(() => buffered.arrayBuffer())).byteLength
        ).toBe(1024 * 1024 + 1);
      })
  );

  it.live("a streaming fetch is refused a private address too", () =>
    Effect.gen(function* () {
      const network = createContainerNetwork(() => new Response("secret"));
      expect(
        yield* failed(
          Effect.promise(() =>
            createContainerStreamingFetch(network.env, {
              maxBytes: 1024,
              timeoutMs: 60_000,
            })("https://looks-fine.example/", ["10.0.0.7"], {})
          )
        )
      ).toBeInstanceOf(SsrfError);
      expect(network.requests).toEqual([]);
    })
  );
});
