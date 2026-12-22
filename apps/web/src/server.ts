import clientBuild from "virtual:teak-client";
import { Clock, Effect, Option } from "effect";
import { pageModules } from "./app/pages";
import { isAppPath, legacyHostRedirect } from "./lib/legacyHost";
import { analyticsProxy } from "./server/analyticsProxy";
import { clientFilesOf } from "./server/clientFiles";
import { readV1ThroughCoreWorker } from "./server/coreWorker";
import { reportRequestFailure, requestAnnotations } from "./server/errorReport";
import { appAssetResponse } from "./server/missingAsset";
import { failedPage, localeOf } from "./server/plainPages";
import { renderPage } from "./server/renderPage";
import { withRequest } from "./server/requestStorage";
import { runWeb } from "./server/runtime";
import { createNonce, withSecurityHeaders } from "./server/securityHeaders";
import { ServerTimings } from "./server/serverTiming";
import { withSession } from "./server/session";
import { siteResponse } from "./server/site/serveSite";
import { workerResponse } from "./server/workerRoutes";

const clientFiles = clientFilesOf(clientBuild, pageModules);
readV1ThroughCoreWorker();

/**
 * One request to the web Worker, in a `web.request` span: the old
 * app.teakvault.com's redirects, the site on teakvault.com, or under /app a
 * built file, the PostHog proxy, or the app itself, each with Teak's
 * security headers.
 * A failure is reported once (unless the browser went away). A page that
 * failed answers with one that says so; anything else is rethrown as thrown,
 * so Workers logs it.
 */
const serve = Effect.fn("web.request")(
  function* (request: Request) {
    const url = new URL(request.url);
    const legacy = legacyHostRedirect(request);
    if (legacy) {
      return withSecurityHeaders(legacy);
    }
    // Everything outside /app is the site (apps/docs).
    if (!isAppPath(url.pathname)) {
      return yield* siteResponse(request);
    }
    const asset = yield* appAssetResponse(request);
    if (Option.isSome(asset)) {
      return asset.value;
    }
    // The PostHog proxy answers before the app runs, so it never sits
    // behind sign-in. Its replies keep PostHog's caching and gain only the
    // security headers they lack.
    const analytics = yield* analyticsProxy(request);
    if (Option.isSome(analytics)) {
      return withSecurityHeaders(analytics.value);
    }
    const nonce = createNonce();
    const timings = new ServerTimings(yield* Clock.currentTimeMillis);
    const response = yield* withSession(request, (session) =>
      Effect.gen(function* () {
        timings.since("auth", "start");
        timings.mark("authed");
        const context = { nonce, session, timings };
        const answered = yield* workerResponse(request, context);
        if (Option.isSome(answered)) {
          return answered.value;
        }
        // The page's reads and timings find their request by its context.
        const services = yield* Effect.context<never>();
        return yield* Effect.promise(() =>
          withRequest(context, () =>
            Effect.runPromiseWith(services)(
              renderPage(request, context, clientFiles)
            )
          )
        ).pipe(
          Effect.catchCause((cause) =>
            Effect.andThen(
              reportRequestFailure(cause, request),
              failedPage(
                { locale: localeOf(request), nonce },
                url.pathname + url.search
              )
            )
          )
        );
      })
    );
    yield* Effect.annotateCurrentSpan(
      "http.response.status_code",
      response.status
    );
    const secured = withSecurityHeaders(response, nonce);
    timings.since("app", "start");
    const serverTiming = timings.header();
    if (serverTiming) {
      secured.headers.append("Server-Timing", serverTiming);
    }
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

export default {
  fetch: (request: Request) => runWeb(serve(request)),
};
