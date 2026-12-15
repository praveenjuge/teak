import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import { Effect } from "effect";
import { WorkerPlatform } from "../runtime";
import { SiteAssets, serveSite, siteAssetsFrom } from "./markdownNegotiation";

/**
 * A request for the site on teakvault.com (apps/docs), which this Worker
 * serves beside the app: the static pages the build copied in, or a page's
 * Markdown twin for `Accept: text/markdown`. A build without the site (local
 * development, self-hosting) sends `/` to the app instead.
 */
export const siteResponse = Effect.fn("web.site")(function* (request: Request) {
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
