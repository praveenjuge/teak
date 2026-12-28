import { APP_BASE_PATH } from "@teak/shared/web/webRoutes";
import { Effect } from "effect";
import { WorkerPlatform } from "../runtime";
import { SiteAssets, serveSite, siteAssetsFrom } from "./markdownNegotiation";

/**
 * Cloudflare rewrites a page request that asks for Markdown to this prefix (a
 * URL rewrite rule on the zone, .agents/runbooks/operations.md "Rules set
 * outside the repository"), so only those pages run this Worker.
 */
export const MARKDOWN_PREFIX = "/__markdown";

/** The page a rewritten request was for, or the request as it is. */
export const askedPage = (request: Request): Request => {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(`${MARKDOWN_PREFIX}/`)) {
    return request;
  }
  url.pathname = url.pathname.slice(MARKDOWN_PREFIX.length);
  return new Request(url, request);
};

/**
 * A request for the site on teakvault.com (apps/docs), which this Worker
 * serves beside the app: the static pages the build copied in, or a page's
 * Markdown twin for `Accept: text/markdown`. A build without the site (local
 * development, self-hosting) sends `/` to the app instead.
 */
export const siteResponse = Effect.fn("web.site")(function* (
  received: Request
) {
  const request = askedPage(received);
  const { env } = yield* WorkerPlatform;
  const url = new URL(request.url);
  const toApp = () =>
    Response.redirect(new URL(`${APP_BASE_PATH}/`, url).toString(), 302);
  const assets = env.ASSETS;
  if (!assets) {
    return url.pathname === "/" ? toApp() : notFound();
  }
  const response = yield* serveSite(request).pipe(
    Effect.provideService(
      SiteAssets,
      siteAssetsFrom({ fetch: (input) => assets.fetch(input) })
    )
  );
  return response.status === 404 && url.pathname === "/" ? toApp() : response;
});

const notFound = () =>
  new Response("Not found", {
    status: 404,
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
