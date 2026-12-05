import { INBOUND_EMAIL_PATHS } from "@teak/files-protocol";
import { signedHeaders } from "./payload";
import type { Deps, EmailEnv, TeakApiInbound } from "./types";

// Where Save by email hands a message: Convex's `/inbound/email` routes over
// signed HTTPS, or teak-api's `InboundEmail` entrypoint over the
// `TEAK_API_INBOUND` service binding, with the same payloads and answers.
// `inboundTarget` is the one place that chooses: teak-api only where that
// binding exists and `INBOUND_BACKEND` is `teak-api` (the local stack sets
// both when it runs teak-api), Convex everywhere else. Phase 14 chooses per
// account here.

export const CONVEX_TIMEOUT_MS = 30_000;

export type InboundTarget =
  | { kind: "convex"; secret: string; siteUrl: string }
  | { inbound: TeakApiInbound; kind: "teak-api" };

/** The backend this message goes to, or null while none is configured. */
export const inboundTarget = (env: EmailEnv): InboundTarget | null => {
  if (env.INBOUND_BACKEND === "teak-api" && env.TEAK_API_INBOUND) {
    return { inbound: env.TEAK_API_INBOUND, kind: "teak-api" };
  }
  const secret = env.EMAIL_INBOUND_SIGNING_SECRET;
  const siteUrl = env.CONVEX_SITE_URL;
  return secret && siteUrl ? { kind: "convex", secret, siteUrl } : null;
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
