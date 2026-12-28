import type { PinnedFetch } from "@teak/shared/files/ssrf";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { makeFetcher } from "../../fetcher/src/handler";
import { FakeBucket } from "../test/testsupport";
import { type ArchivePageEnv, archivePage } from "./archivePage";

const PUBLIC = "93.184.216.34";
const DESTINATION = "users/u1/cards/c1/page-archive/r1-archive.html";
const PAGE_URL = "https://site.example/post";

const ONE_PIXEL_PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
  ),
  (char) => char.charCodeAt(0)
);

const network = (
  routes: Record<string, () => Response>,
  dns: Record<string, string[]> = {}
) => {
  const requested: string[] = [];
  const pinnedFetch: PinnedFetch = (url) => {
    requested.push(url);
    return Promise.resolve(
      routes[url]?.() ?? new Response("Not found", { status: 404 })
    );
  };
  const resolveDns = (hostname: string) =>
    Promise.resolve(dns[hostname] ?? [PUBLIC]);
  const handle = makeFetcher({ pinnedFetch, resolveDns });
  const bucket = new FakeBucket();
  const env = {
    BUCKET: bucket as unknown as R2Bucket,
    LINK_FETCHER: {
      get: () => ({
        fetch: (request: Request) => Effect.runPromise(handle(request)),
      }),
      idFromName: (name: string) => name,
    } as unknown as DurableObjectNamespace,
    LINK_FETCHER_INSTANCES: "1",
  } satisfies ArchivePageEnv;
  const archive = (options: { lean?: true } = {}) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const result = yield* archivePage(env, {
          capturedAt: 1,
          destinationKey: DESTINATION,
          url: PAGE_URL,
          ...options,
        });
        const stored = bucket.objects.get(DESTINATION)?.bytes;
        return {
          html: stored ? new TextDecoder().decode(stored) : "",
          result,
        };
      })
    );
  return { archive, requested };
};

const html = (body: string) => () =>
  new Response(`<html><head>${body}</head><body><p>Post</p></body></html>`, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });

describe("archive-page subresources", () => {
  it.live("a stylesheet that redirects to a private address is refused", () =>
    Effect.gen(function* () {
      const { archive, requested } = network({
        [PAGE_URL]: html('<link rel="stylesheet" href="/s.css">'),
        "https://site.example/s.css": () =>
          Response.redirect("http://10.0.0.5/s.css", 302),
        "http://10.0.0.5/s.css": () =>
          new Response(".private{color:red}", {
            headers: { "content-type": "text/css" },
          }),
      });

      const { html: archived, result } = yield* Effect.promise(() => archive());

      expect(result).toMatchObject({ kind: "full", stored: true });
      expect(requested).not.toContain("http://10.0.0.5/s.css");
      expect(archived).not.toContain(".private");
    })
  );

  it.live("an image on a host that resolves to loopback is never fetched", () =>
    Effect.gen(function* () {
      const { archive, requested } = network(
        {
          [PAGE_URL]: () =>
            new Response(
              '<html><body><img src="https://inside.example/a.png" alt="inside"><img src="https://cdn.example/b.png" alt="public"></body></html>',
              { headers: { "content-type": "text/html" } }
            ),
          "https://cdn.example/b.png": () =>
            new Response(ONE_PIXEL_PNG, {
              headers: { "content-type": "image/png" },
            }),
        },
        { "inside.example": ["127.0.0.1"] }
      );

      const { html: archived } = yield* Effect.promise(() => archive());

      expect(requested).not.toContain("https://inside.example/a.png");
      expect(requested).toContain("https://cdn.example/b.png");
      expect(archived).toContain('alt="public"');
      expect(archived).toMatch(
        /<img src="data:image\/png;base64,[^"]+" alt="public">/u
      );
      expect(archived).toMatch(/alt="inside" data-teak-dropped/u);
    })
  );

  it.live("a stylesheet one byte over 4 MiB is left out", () =>
    Effect.gen(function* () {
      const tooBig = `.big{color:red}${" ".repeat(4 * 1024 * 1024 + 1 - 15)}`;
      const { archive } = network({
        [PAGE_URL]: html(
          '<link rel="stylesheet" href="/big.css"><link rel="stylesheet" href="/ok.css">'
        ),
        "https://site.example/big.css": () =>
          new Response(tooBig, { headers: { "content-type": "text/css" } }),
        "https://site.example/ok.css": () =>
          new Response(".ok{color:blue}", {
            headers: { "content-type": "text/css" },
          }),
      });

      const { html: archived } = yield* Effect.promise(() => archive());

      expect(archived).not.toContain(".big{color:red}");
      expect(archived).toContain(".ok{color:blue}");
    })
  );

  it.live(
    "a lean retry fetches at most 20 assets, and still keeps the page",
    () =>
      Effect.gen(function* () {
        const images = Array.from(
          { length: 30 },
          (_, index) => `https://cdn.example/${String(index)}.png`
        );
        const routes: Record<string, () => Response> = {
          [PAGE_URL]: () =>
            new Response(
              `<html><body><p>Post</p>${images
                .map((url) => `<img src="${url}" alt="">`)
                .join("")}</body></html>`,
              { headers: { "content-type": "text/html" } }
            ),
        };
        for (const url of images) {
          routes[url] = () =>
            new Response(ONE_PIXEL_PNG, {
              headers: { "content-type": "image/png" },
            });
        }
        const fetchedImages = (requested: string[]) =>
          requested.filter((url) => url.startsWith("https://cdn.example/"))
            .length;

        const full = network(routes);
        yield* Effect.promise(() => full.archive());
        const lean = network(routes);
        const { html: archived, result } = yield* Effect.promise(() =>
          lean.archive({ lean: true })
        );

        expect(fetchedImages(full.requested)).toBe(30);
        expect(fetchedImages(lean.requested)).toBeLessThanOrEqual(20);
        expect(fetchedImages(lean.requested)).toBeGreaterThan(0);
        expect(result).toMatchObject({ kind: "full", stored: true });
        expect(archived).toContain("<p>Post</p>");
      })
  );
});
