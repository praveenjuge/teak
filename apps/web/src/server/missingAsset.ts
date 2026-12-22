import { Effect, Option } from "effect";
import { WorkerPlatform } from "./runtime";
import { withSecurityHeaders } from "./securityHeaders";

const ASSETS_PREFIX = "/app/assets/";

/**
 * The app's own built files. The Worker runs before the static assets for
 * them (cloudflare.config.ts `runWorkerFirst`) only to answer a miss: served
 * directly, a missing file is the site's 404 page with public/_headers'
 * year-long immutable `Cache-Control`, and a browser that keeps it never asks
 * for the file again, not even on a reload.
 *
 * A file is missing when an open tab asks for one an older deploy had, or
 * when a new deploy's page reaches a Cloudflare location that doesn't have
 * that deploy yet. A 404 that's never cached lets the next load ask again.
 */
export const appAssetResponse = Effect.fn("web.asset")(function* (
  request: Request
) {
  if (!new URL(request.url).pathname.startsWith(ASSETS_PREFIX)) {
    return Option.none<Response>();
  }
  const assets = (yield* WorkerPlatform).env.ASSETS;
  const file = assets
    ? yield* Effect.promise((): Promise<Response> => assets.fetch(request))
    : null;
  if (file && file.status !== 404) {
    return Option.some(file);
  }
  return Option.some(
    withSecurityHeaders(
      new Response("Not found", {
        status: 404,
        headers: {
          "Cache-Control": "no-store",
          "Content-Type": "text/plain; charset=utf-8",
        },
      })
    )
  );
});
