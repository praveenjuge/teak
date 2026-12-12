/**
 * `POST /app-store-connect/events`: App Store Connect's webhook for the Apple
 * app. A version state change (in review, ready for distribution, rejected)
 * starts the Apple Release Status workflow on GitHub, which updates the
 * release issue and starts the Mac release once iOS is live. Other events
 * and Apple's pings are only acknowledged.
 *
 * Apple signs each body with the webhook's secret: `x-apple-signature:
 * hmacsha256=<hex>`. Without the secret or the GitHub token the route
 * answers 404, as on a self-hosted deployment.
 */
import { Effect, Result } from "effect";
import { Hex } from "effect/encoding";
import { HttpClient, HttpClientRequest } from "effect/http";
import { vendorHttpClient } from "../../http/safeHttpClient";
import { readSecret, settings } from "../../services/config";
import { cryptoLayer, verifyHmacSha256 } from "../../services/crypto";

export interface AppStoreConnectEnv {
  /** The `secret` the App Store Connect webhook was created with. */
  APP_STORE_CONNECT_WEBHOOK_SECRET?: string;
  /** A fine-grained GitHub token with Actions: write on praveenjuge/teak. */
  GITHUB_RELEASE_DISPATCH_TOKEN?: string;
}

const STATUS_WORKFLOW =
  "https://api.github.com/repos/praveenjuge/teak/actions/workflows/apple-release-status.yml/dispatches";
const VERSION_STATE_UPDATED = "appStoreVersionAppVersionStateUpdated";

const signatureMatches = Effect.fnUntraced(function* (
  body: string,
  header: string | null,
  secret: string
) {
  if (header?.startsWith("hmacsha256=") !== true) {
    return false;
  }
  const signature = Hex.decode(header.slice("hmacsha256=".length));
  if (Result.isFailure(signature) || signature.success.length === 0) {
    return false;
  }
  return yield* verifyHmacSha256(secret, signature.success, body);
});

const eventType = (body: string): string | null =>
  Result.try(() => {
    const type = JSON.parse(body)?.data?.type;
    return typeof type === "string" ? type : null;
  }).pipe(Result.getOrElse(() => null));

/** Starts the Apple Release Status workflow; false when GitHub refused. */
const dispatchStatusWorkflow = Effect.fn("GitHub.dispatchReleaseStatus")(
  function* (token: string) {
    const client = yield* HttpClient.HttpClient;
    const dispatch = yield* client.execute(
      HttpClientRequest.post(STATUS_WORKFLOW).pipe(
        HttpClientRequest.bearerToken(token),
        HttpClientRequest.setHeaders({
          Accept: "application/vnd.github+json",
          "User-Agent": "teak-core-worker",
          "X-GitHub-Api-Version": "2022-11-28",
        }),
        HttpClientRequest.bodyJsonUnsafe({
          ref: "main",
          inputs: { dry_run: false, source: "app-store-connect" },
        })
      )
    );
    if (dispatch.status >= 200 && dispatch.status < 300) {
      return true;
    }
    const detail = yield* dispatch.text.pipe(Effect.orElseSucceed(() => ""));
    yield* Effect.logError("[app-store-connect] workflow dispatch failed").pipe(
      Effect.annotateLogs({ status: dispatch.status, detail })
    );
    return false;
  }
);

/** The webhook, as an Effect: checks Apple's signature, then dispatches. */
export const appStoreConnectWebhook = Effect.fn("AppStoreConnect.webhook")(
  function* (request: Request, env: AppStoreConnectEnv) {
    const secret = readSecret(env, settings.appStoreConnectWebhookSecret);
    const token = readSecret(env, settings.githubReleaseDispatchToken);
    if (!(secret && token)) {
      return new Response("Not found", { status: 404 });
    }
    const body = yield* Effect.promise(() => request.text());
    const signed = yield* signatureMatches(
      body,
      request.headers.get("x-apple-signature"),
      secret
    );
    if (!signed) {
      return new Response("Forbidden", { status: 403 });
    }
    if (eventType(body) !== VERSION_STATE_UPDATED) {
      return new Response("OK", { status: 200 });
    }
    // A 5xx makes Apple deliver the event again later.
    const dispatched = yield* dispatchStatusWorkflow(token).pipe(
      Effect.catchTag("HttpClientError", (error) =>
        Effect.logError("[app-store-connect] workflow dispatch failed").pipe(
          Effect.annotateLogs({ error: error.message }),
          Effect.as(false)
        )
      )
    );
    return dispatched
      ? new Response("Accepted", { status: 202 })
      : new Response("Bad gateway", { status: 502 });
  }
);

export const handleAppStoreConnectWebhook = (
  request: Request,
  env: AppStoreConnectEnv,
  fetcher?: typeof fetch
): Promise<Response> =>
  Effect.runPromise(
    appStoreConnectWebhook(request, env).pipe(
      Effect.provide([vendorHttpClient(fetcher), cryptoLayer])
    )
  );
