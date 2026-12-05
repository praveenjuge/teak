import { INBOUND_EMAIL_PATHS } from "@teak/files-protocol";
import { routeAccount } from "../edge/accountRouteCache";
import { signedHeaders } from "./payload";
import type { Deps, EmailEnv, TeakApiInbound } from "./types";

// Where Save by email hands a message: Convex's `/inbound/email` routes over
// signed HTTPS, or teak-api's `InboundEmail` entrypoint over the
// `TEAK_API_INBOUND` service binding, with the same payloads and answers.
// `inboundTarget` is the one place that chooses: teak-api for every sender
// where `INBOUND_BACKEND` is `teak-api` (the local stack that runs all
// writes there), else the sender's account's backend as the routing table
// says (`TEAK_API_EDGE`, src/edge/accountRouteCache.ts), else Convex.

export const CONVEX_TIMEOUT_MS = 30_000;

export type InboundTarget =
  | { kind: "convex"; secret: string; siteUrl: string }
  | { inbound: TeakApiInbound; kind: "teak-api" };

/** Thrown so the sender retries: the account is moving to teak-api. */
export class AccountMovingError extends Error {
  override readonly name = "AccountMovingError";
  constructor() {
    super("account_moving");
  }
}

const convexTarget = (env: EmailEnv): InboundTarget | null => {
  const secret = env.EMAIL_INBOUND_SIGNING_SECRET;
  const siteUrl = env.CONVEX_SITE_URL;
  return secret && siteUrl ? { kind: "convex", secret, siteUrl } : null;
};

/** Whether any backend can take a message, before the sender is known. */
export const inboundConfigured = (env: EmailEnv): boolean =>
  Boolean(
    (env.INBOUND_BACKEND === "teak-api" && env.TEAK_API_INBOUND) ||
      convexTarget(env)
  );

/**
 * The backend the verified sender's message goes to, or null while none is
 * configured. Throws `AccountMovingError` while the sender's account moves.
 */
export const inboundTarget = async (
  env: EmailEnv,
  sender: string
): Promise<InboundTarget | null> => {
  if (env.INBOUND_BACKEND === "teak-api" && env.TEAK_API_INBOUND) {
    return { inbound: env.TEAK_API_INBOUND, kind: "teak-api" };
  }
  if (env.TEAK_API_EDGE && env.TEAK_API_INBOUND) {
    const route = await routeAccount(env, { sender });
    if (route?.backend === "moving") {
      throw new AccountMovingError();
    }
    if (route?.backend === "cloudflare") {
      return { inbound: env.TEAK_API_INBOUND, kind: "teak-api" };
    }
  }
  return convexTarget(env);
};

/** Posts one inbound request, and answers as the backend's route does. */
export const postInbound = async (
  deps: Deps,
  target: InboundTarget,
  path: string,
  body: string
): Promise<Response> => {
  if (target.kind === "teak-api") {
    const payload: unknown = JSON.parse(body);
    const answer =
      path === INBOUND_EMAIL_PATHS.email
        ? await target.inbound.ingest(payload)
        : await target.inbound.attachment(payload);
    return Response.json(answer.body, {
      headers: answer.headers,
      status: answer.status,
    });
  }
  return await deps.fetch(new URL(path, target.siteUrl).toString(), {
    body,
    headers: await signedHeaders(target.secret, path, body, deps.now()),
    method: "POST",
    signal: deps.timeout(CONVEX_TIMEOUT_MS),
  });
};
