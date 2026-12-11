/**
 * Markdown content negotiation for the docs site: an `Accept: text/markdown`
 * request for a page gets the page's Markdown twin, which Blume writes next
 * to its HTML. The Worker (`worker.ts`) runs it as an HttpEffect before the
 * static assets.
 */
import { Context, Effect, Option } from "effect";
import { SITE_HEADERS } from "./siteHeaders";

const MARKDOWN = "text/markdown";
const MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8";

/** The site's static assets: the Worker's ASSETS binding. */
export class SiteAssets extends Context.Service<
  SiteAssets,
  { readonly fetch: (input: Request) => Effect.Effect<Response> }
>()("teak-site/SiteAssets") {}

/** The ASSETS binding as SiteAssets. A binding that throws is a defect. */
export const siteAssetsFrom = (binding: {
  fetch: (input: Request) => Promise<Response>;
}): SiteAssets["Service"] => ({
  fetch: (input) => Effect.promise(() => binding.fetch(input)),
});

function mediaRanges(accept: string | null): { type: string; q: number }[] {
  return (accept ?? "").split(",").map((range) => {
    const [type, ...params] = range.split(";");
    const q = params
      .map((param) => param.trim().toLowerCase())
      .find((param) => param.startsWith("q="));
    return {
      type: type.trim().toLowerCase(),
      q: q ? Number.parseFloat(q.slice(2)) : 1,
    };
  });
}

export function wantsMarkdown(accept: string | null): boolean {
  return mediaRanges(accept).some(
    (range) => range.type === MARKDOWN && range.q > 0
  );
}

// The most specific range that matches HTML sets its quality (RFC 9110,
// 12.5.1), so `text/html;q=0` refuses HTML even when `*/*` is listed.
function acceptsHtml(accept: string | null): boolean {
  const ranges = mediaRanges(accept);
  const range = ["text/html", "text/*", "*/*"]
    .map((type) => ranges.find((candidate) => candidate.type === type))
    .find((candidate) => candidate !== undefined);
  return (range?.q ?? 0) > 0;
}

// Blume writes each page's Markdown next to its HTML: / becomes /index.md,
// /docs becomes /docs.md. Asset paths, the ones with an extension, have no
// Markdown twin.
export function markdownPathFor(pathname: string): string | null {
  const clean = pathname.replace(/\/+$/, "");
  if (clean === "") {
    return "/index.md";
  }
  if ((clean.split("/").pop() ?? "").includes(".")) {
    return null;
  }
  return `${clean}.md`;
}

export function withVaryAccept(response: Response): Response {
  const existing = response.headers.get("Vary");
  const varies =
    existing?.split(",").map((value) => value.trim().toLowerCase()) ?? [];
  if (varies.includes("*") || varies.includes("accept")) {
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set("Vary", existing ? `${existing}, Accept` : "Accept");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function markdownResponse(asset: Response): Response {
  const headers = new Headers(asset.headers);
  headers.set("Content-Type", MARKDOWN_CONTENT_TYPE);
  return withVaryAccept(
    new Response(asset.body, {
      status: asset.status,
      statusText: asset.statusText,
      headers,
    })
  );
}

// Both misses carry a Markdown body with a way onward, which is what an agent
// needs to recover: 404 when the page itself doesn't exist, 406 when it only
// lacks a Markdown twin and the client won't take HTML. The path is left out of the body so a crafted URL
// can't inject Markdown images or links.
function markdownMiss(pageExists: boolean, method: string): Response {
  const body = pageExists
    ? "# No Markdown for this page\n\nThis page exists on teakvault.com, but only as HTML: ask for it with `Accept: text/html`. https://teakvault.com/llms.txt lists every agent-readable page, and https://teakvault.com/sitemap.xml lists every page.\n"
    : "# Page not found\n\nThere is no page at this address on teakvault.com. https://teakvault.com/llms.txt lists every agent-readable page, and https://teakvault.com/sitemap.xml lists every page.\n";
  return new Response(method === "HEAD" ? null : body, {
    status: pageExists ? 406 : 404,
    headers: {
      ...SITE_HEADERS,
      "Cache-Control": "private, no-store",
      "Content-Type": MARKDOWN_CONTENT_TYPE,
      Vary: "Accept",
    },
  });
}

// Answers an `Accept: text/markdown` request from the page's Markdown twin.
// None for anything else (other methods, asset paths with an extension,
// redirects) so the caller serves the assets as usual.
export const negotiateMarkdown = Effect.fn("negotiateMarkdown")(function* (
  request: Request
) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return Option.none<Response>();
  }
  if (!wantsMarkdown(request.headers.get("Accept"))) {
    return Option.none<Response>();
  }
  const url = new URL(request.url);
  const markdownPath = markdownPathFor(url.pathname);
  if (!markdownPath) {
    return Option.none<Response>();
  }
  yield* Effect.annotateCurrentSpan("docs.markdown_path", markdownPath);
  const assets = yield* SiteAssets;
  const twin = yield* assets.fetch(
    new Request(new URL(markdownPath, url), {
      method: request.method,
      headers: request.headers,
    })
  );
  if (
    twin.status === 304 ||
    (twin.ok && twin.headers.get("Content-Type")?.includes(MARKDOWN) === true)
  ) {
    return Option.some(markdownResponse(twin));
  }
  if (twin.status >= 500) {
    return Option.some(twin);
  }
  const page = yield* assets.fetch(request);
  if (page.status >= 300 && page.status < 400) {
    return Option.some(page);
  }
  if (page.status >= 500) {
    return Option.some(page);
  }
  if (page.ok && acceptsHtml(request.headers.get("Accept"))) {
    return Option.some(withVaryAccept(page));
  }
  return Option.some(markdownMiss(page.ok, request.method));
});

/**
 * Every request the Worker answers: a Markdown twin when one is asked for,
 * otherwise the asset, with HTML varying on Accept because Markdown does.
 */
export const serveSite = Effect.fn("serveSite")(function* (request: Request) {
  const negotiated = yield* negotiateMarkdown(request);
  if (Option.isSome(negotiated)) {
    return negotiated.value;
  }
  const response = yield* (yield* SiteAssets).fetch(request);
  return response.headers.get("Content-Type")?.includes("text/html")
    ? withVaryAccept(response)
    : response;
});
