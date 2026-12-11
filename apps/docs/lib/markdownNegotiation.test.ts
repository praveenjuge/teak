import { describe, expect, test } from "bun:test";
import { Effect, Option } from "effect";
import {
  markdownPathFor,
  negotiateMarkdown,
  SiteAssets,
  siteAssetsFrom,
  wantsMarkdown,
  withVaryAccept,
} from "./markdownNegotiation";
import { SITE_HEADERS } from "./siteHeaders";

const MARKDOWN_CT = "text/markdown; charset=utf-8";

/** The Worker's ASSETS binding, as the tests fake it. */
interface AssetsBinding {
  fetch: (input: Request) => Promise<Response>;
}

/** negotiateMarkdown against a fake binding; null for no answer. */
const negotiate = (request: Request, assets: AssetsBinding) =>
  Effect.runPromise(
    negotiateMarkdown(request).pipe(
      Effect.map(Option.getOrNull),
      Effect.provideService(SiteAssets, siteAssetsFrom(assets))
    )
  );

function assetsWith(
  routes: Record<string, { body: string; contentType: string }>
): AssetsBinding {
  return {
    fetch: (input) => {
      const url = new URL(input.url);
      const route = routes[url.pathname];
      if (!route) {
        return Promise.resolve(new Response("not found", { status: 404 }));
      }
      return Promise.resolve(
        new Response(route.body, {
          headers: { "Content-Type": route.contentType },
        })
      );
    },
  };
}

function request(path: string, accept: string | null): Request {
  const headers = new Headers();
  if (accept !== null) {
    headers.set("Accept", accept);
  }
  return new Request(`https://teakvault.com${path}`, { headers });
}

describe("wantsMarkdown", () => {
  test("is case-insensitive and ignores parameters", () => {
    expect(wantsMarkdown("Text/Markdown; charset=utf-8")).toBe(true);
  });

  test("accepts Markdown among other types", () => {
    expect(wantsMarkdown("text/html;q=0.9, text/markdown;q=0.8")).toBe(true);
  });

  test("rejects a zero quality value", () => {
    expect(wantsMarkdown("text/markdown;q=0")).toBe(false);
    expect(wantsMarkdown("text/markdown;Q=0")).toBe(false);
  });

  test("rejects HTML-only and missing Accept headers", () => {
    expect(wantsMarkdown("text/html, application/xhtml+xml")).toBe(false);
    expect(wantsMarkdown(null)).toBe(false);
  });

  test("does not match lookalike types", () => {
    expect(wantsMarkdown("application/x-markdown")).toBe(false);
  });
});

describe("markdownPathFor", () => {
  test("maps the homepage to /index.md", () => {
    expect(markdownPathFor("/")).toBe("/index.md");
  });

  test("maps page paths to their .md twin", () => {
    expect(markdownPathFor("/docs")).toBe("/docs.md");
    expect(markdownPathFor("/docs/")).toBe("/docs.md");
    expect(markdownPathFor("/docs/features/import")).toBe(
      "/docs/features/import.md"
    );
  });

  test("leaves asset paths alone", () => {
    expect(markdownPathFor("/favicon.ico")).toBeNull();
    expect(markdownPathFor("/_astro/app.123.css")).toBeNull();
  });
});

describe("negotiateMarkdown", () => {
  test("serves the Markdown twin with negotiation headers", async () => {
    const assets = assetsWith({
      "/index.md": { body: "# Teak\n", contentType: MARKDOWN_CT },
    });
    const result = await negotiate(request("/", "text/markdown"), assets);
    expect(result?.status).toBe(200);
    expect(result?.headers.get("Content-Type")).toBe(MARKDOWN_CT);
    expect(result?.headers.get("Vary")).toContain("Accept");
    expect(await result?.text()).toBe("# Teak\n");
  });

  test("answers a Markdown 404 when nothing exists at the path", async () => {
    const assets = assetsWith({});
    const result = await negotiate(
      request("/no-such-page", "text/markdown"),
      assets
    );
    expect(result?.status).toBe(404);
    expect(result?.headers.get("Content-Type")).toBe(MARKDOWN_CT);
    const body = await result?.text();
    expect(body?.length).toBeGreaterThan(20);
    expect(body).toContain("https://teakvault.com/llms.txt");
    expect(result?.headers.get("Access-Control-Allow-Origin")).toBe("*");
    for (const [name, value] of Object.entries(SITE_HEADERS)) {
      expect(result?.headers.get(name)).toBe(value);
    }
    expect(result?.headers.get("Content-Type")).toBe(
      "text/markdown; charset=utf-8"
    );
  });

  test("answers 406 when the page exists only as HTML", async () => {
    const assets = assetsWith({
      "/pricing": { body: "<html></html>", contentType: "text/html" },
    });
    const result = await negotiate(
      request("/pricing", "text/markdown"),
      assets
    );
    expect(result?.status).toBe(406);
    expect(await result?.text()).toContain("Accept: text/html");
  });

  test("serves the HTML page when the client also accepts HTML", async () => {
    const assets = assetsWith({
      "/pricing": { body: "<html></html>", contentType: "text/html" },
    });
    for (const accept of [
      "text/markdown, text/html;q=0.9",
      "text/markdown, */*;q=0.1",
    ]) {
      const result = await negotiate(request("/pricing", accept), assets);
      expect(result?.status).toBe(200);
      expect(result?.headers.get("Content-Type")).toBe("text/html");
      expect(result?.headers.get("Vary")).toContain("Accept");
      expect(await result?.text()).toBe("<html></html>");
    }
  });

  test("answers 406 when the client refuses HTML", async () => {
    const assets = assetsWith({
      "/pricing": { body: "<html></html>", contentType: "text/html" },
    });
    for (const accept of [
      "text/markdown, text/html;q=0",
      "text/markdown, */*;q=0.1, text/html;q=0",
      "text/markdown, */*;q=0.1, text/*;q=0",
    ]) {
      const result = await negotiate(request("/pricing", accept), assets);
      expect(result?.status).toBe(406);
    }
  });

  test("does not serve a twin that comes back as HTML", async () => {
    const assets = assetsWith({
      "/docs.md": { body: "<html></html>", contentType: "text/html" },
      "/docs": { body: "<html></html>", contentType: "text/html" },
    });
    const result = await negotiate(request("/docs", "text/markdown"), assets);
    expect(result?.status).toBe(406);
  });

  test("forwards the client's headers when it fetches the twin", async () => {
    const seen: Headers[] = [];
    const assets: AssetsBinding = {
      fetch: (input) => {
        seen.push(input.headers);
        return Promise.resolve(
          new Response(null, {
            status: 304,
            headers: { "Content-Type": MARKDOWN_CT },
          })
        );
      },
    };
    const conditional = new Request("https://teakvault.com/docs", {
      headers: { Accept: "text/markdown", "If-None-Match": '"abc"' },
    });
    const result = await negotiate(conditional, assets);
    expect(seen[0]?.get("If-None-Match")).toBe('"abc"');
    expect(result?.status).toBe(304);
    expect(result?.headers.get("Vary")).toContain("Accept");
  });

  test("passes existing asset paths through, such as llms.txt", async () => {
    const assets = assetsWith({
      "/llms.txt": { body: "# Teak", contentType: "text/plain" },
    });
    const result = await negotiate(
      request("/llms.txt", "text/markdown, text/plain, */*"),
      assets
    );
    expect(result).toBeNull();
  });

  test("keeps the path out of the Markdown miss body", async () => {
    const result = await negotiate(
      request("/x![a](evil)", "text/markdown"),
      assetsWith({})
    );
    expect(await result?.text()).not.toContain("evil");
  });

  test("sends no body for a HEAD request", async () => {
    const assets = assetsWith({});
    const head = new Request("https://teakvault.com/nope", {
      method: "HEAD",
      headers: { Accept: "text/markdown" },
    });
    const result = await negotiate(head, assets);
    expect(result?.status).toBe(404);
    expect(await result?.text()).toBe("");
  });

  test("keeps a redirect instead of answering 406", async () => {
    const assets: AssetsBinding = {
      fetch: (input) => {
        const path = new URL(input.url).pathname;
        return Promise.resolve(
          path === "/old"
            ? new Response(null, { status: 301, headers: { Location: "/new" } })
            : new Response("nope", { status: 404 })
        );
      },
    };
    const result = await negotiate(request("/old", "text/markdown"), assets);
    expect(result?.status).toBe(301);
  });
});

describe("withVaryAccept", () => {
  test("appends to an existing Vary", () => {
    const response = withVaryAccept(
      new Response("ok", { headers: { Vary: "Accept-Encoding" } })
    );
    expect(response.headers.get("Vary")).toBe("Accept-Encoding, Accept");
  });

  test("leaves a response that already varies on Accept untouched", () => {
    const original = new Response("ok", { headers: { Vary: "accept" } });
    expect(withVaryAccept(original)).toBe(original);
  });
});

describe("worker fetch", () => {
  test("marks a plain HTML response with Vary: Accept", async () => {
    const { default: worker } = await import("../worker");
    const assets = assetsWith({
      "/docs/testing": { body: "<html></html>", contentType: "text/html" },
    });
    const response = await worker.fetch(request("/docs/testing", "text/html"), {
      ASSETS: assets,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Vary")).toBe("Accept");
  });

  test("passes other assets through unchanged", async () => {
    const { default: worker } = await import("../worker");
    const assets = assetsWith({
      "/llms.txt": { body: "# teak\n", contentType: "text/plain" },
    });
    const response = await worker.fetch(request("/llms.txt", "text/markdown"), {
      ASSETS: assets,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("text/plain");
    expect(response.headers.get("Vary")).toBeNull();
  });

  test("answers a Markdown twin through the HttpEffect, headers and all", async () => {
    const { default: worker } = await import("../worker");
    const assets = assetsWith({
      "/docs.md": { body: "# Docs\n", contentType: MARKDOWN_CT },
    });
    const response = await worker.fetch(request("/docs", "text/markdown"), {
      ASSETS: assets,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe(MARKDOWN_CT);
    expect(response.headers.get("Vary")).toBe("Accept");
    expect(await response.text()).toBe("# Docs\n");
  });

  test("keeps a 304, a HEAD miss and a redirect as the assets answer them", async () => {
    const { default: worker } = await import("../worker");
    const notModified = await worker.fetch(
      new Request("https://teakvault.com/docs", {
        headers: { Accept: "text/markdown", "If-None-Match": '"abc"' },
      }),
      {
        ASSETS: {
          fetch: () =>
            Promise.resolve(
              new Response(null, {
                status: 304,
                headers: { "Content-Type": MARKDOWN_CT, ETag: '"abc"' },
              })
            ),
        },
      }
    );
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("ETag")).toBe('"abc"');
    expect(await notModified.text()).toBe("");

    const head = await worker.fetch(
      new Request("https://teakvault.com/nope", {
        method: "HEAD",
        headers: { Accept: "text/markdown" },
      }),
      { ASSETS: assetsWith({}) }
    );
    expect(head.status).toBe(404);
    expect(head.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await head.text()).toBe("");

    const redirect = await worker.fetch(request("/old", "text/html"), {
      ASSETS: {
        fetch: () =>
          Promise.resolve(
            new Response(null, { status: 301, headers: { Location: "/new" } })
          ),
      },
    });
    expect(redirect.status).toBe(301);
    expect(redirect.headers.get("Location")).toBe("/new");
  });
});
