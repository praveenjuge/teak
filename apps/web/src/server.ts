import {
  createServerEntry,
  createStartHandler,
  defaultStreamHandler,
} from "@tanstack/react-start/server";
import { Effect, Option } from "effect";
import { isAppPath, legacyHostRedirect } from "./lib/legacyHost";
import { analyticsProxy } from "./server/analyticsProxy";
import { readV1ThroughCoreWorker } from "./server/coreWorker";
import { keepsLinkHint, sendScriptsAsEarlyHints } from "./server/earlyHints";
import { reportRequestFailure, requestAnnotations } from "./server/errorReport";
import { missingAssetResponse } from "./server/missingAsset";
import { runWeb } from "./server/runtime";
import { createNonce, withSecurityHeaders } from "./server/securityHeaders";
import { siteResponse } from "./server/site/serveSite";

const handle = createStartHandler(defaultStreamHandler);
readV1ThroughCoreWorker();

/**
 * One request to the web Worker, in a `web.request` span: the old
 * app.teakvault.com's redirects, the site on teakvault.com, or under /app a
 * missing asset, the PostHog proxy, or the app itself, each with Teak's
 * security headers.
 * A failure is reported once (unless the browser went away) and rethrown
 * as thrown, so Workers logs it as before.
 */
const serve = Effect.fn("web.request")(
  function* (request: Request) {
    const legacy = legacyHostRedirect(request);
    if (legacy) {
      return withSecurityHeaders(legacy);
    }
    // Everything outside /app is the site (apps/docs).
    if (!isAppPath(new URL(request.url).pathname)) {
      return yield* siteResponse(request);
    }
    const missingAsset = missingAssetResponse(request);
    if (missingAsset) {
      return withSecurityHeaders(missingAsset);
    }
    // The PostHog proxy answers before the app runs, so it never sits
    // behind sign-in. Its replies keep PostHog's caching and gain only the
    // security headers they lack.
    const analytics = yield* analyticsProxy(request);
    if (Option.isSome(analytics)) {
      return withSecurityHeaders(analytics.value);
    }
    const nonce = createNonce();
    const handled = handle(request, {
      context: { nonce },
      // Cloudflare turns a page's preload and preconnect `Link` headers
      // into 103 Early Hints for the next visit, so the stylesheet, font,
      // files host and main scripts start loading before the page is
      // rendered (server/earlyHints.ts).
      responseLinkHeader: { filter: keepsLinkHint },
    });
    const response =
      handled instanceof Response
        ? handled
        : yield* Effect.promise(() => handled);
    yield* Effect.annotateCurrentSpan(
      "http.response.status_code",
      response.status
    );
    const secured = withSecurityHeaders(response, nonce);
    sendScriptsAsEarlyHints(secured.headers);
    return secured;
  },
  (effect, request) =>
    effect.pipe(
      Effect.tapCause((cause) => reportRequestFailure(cause, request)),
      Effect.annotateLogs(requestAnnotations(request)),
      Effect.annotateSpans({
        "http.request.method": request.method,
        "url.path": new URL(request.url).pathname,
      })
    )
);

export default createServerEntry({
  fetch: (request) => runWeb(serve(request)),
});
