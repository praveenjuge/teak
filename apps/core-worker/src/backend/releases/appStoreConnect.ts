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

export interface AppStoreConnectEnv {
  /** The `secret` the App Store Connect webhook was created with. */
  APP_STORE_CONNECT_WEBHOOK_SECRET?: string;
  /** A fine-grained GitHub token with Actions: write on praveenjuge/teak. */
  GITHUB_RELEASE_DISPATCH_TOKEN?: string;
}

const STATUS_WORKFLOW =
  "https://api.github.com/repos/praveenjuge/teak/actions/workflows/apple-release-status.yml/dispatches";
const VERSION_STATE_UPDATED = "appStoreVersionAppVersionStateUpdated";

const encoder = new TextEncoder();

const hexToBytes = (hex: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^(?:[0-9a-f]{2})+$/i.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
};

const signatureMatches = async (
  body: string,
  header: string | null,
  secret: string
): Promise<boolean> => {
  const signature = hexToBytes(header?.replace(/^hmacsha256=/, "") ?? "");
  if (!signature || header?.startsWith("hmacsha256=") !== true) {
    return false;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["verify"]
  );
  return await crypto.subtle.verify(
    "HMAC",
    key,
    signature,
    encoder.encode(body)
  );
};

const eventType = (body: string): string | null => {
  try {
    const type = JSON.parse(body)?.data?.type;
    return typeof type === "string" ? type : null;
  } catch {
    return null;
  }
};

export const handleAppStoreConnectWebhook = async (
  request: Request,
  env: AppStoreConnectEnv,
  fetcher: typeof fetch = fetch
): Promise<Response> => {
  const secret = env.APP_STORE_CONNECT_WEBHOOK_SECRET;
  const token = env.GITHUB_RELEASE_DISPATCH_TOKEN;
  if (!(secret && token)) {
    return new Response("Not found", { status: 404 });
  }
  const body = await request.text();
  if (
    !(await signatureMatches(
      body,
      request.headers.get("x-apple-signature"),
      secret
    ))
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  const type = eventType(body);
  if (type !== VERSION_STATE_UPDATED) {
    return new Response("OK", { status: 200 });
  }
  const dispatch = await fetcher(STATUS_WORKFLOW, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "teak-core-worker",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({
      ref: "main",
      inputs: { dry_run: false, source: "app-store-connect" },
    }),
  });
  if (!dispatch.ok) {
    // A 5xx makes Apple deliver the event again later.
    console.error(
      "[app-store-connect] workflow dispatch failed",
      dispatch.status,
      await dispatch.text().catch(() => "")
    );
    return new Response("Bad gateway", { status: 502 });
  }
  return new Response("Accepted", { status: 202 });
};
