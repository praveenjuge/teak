import { createApp } from "./app";
import { resolveEdgeIdentity } from "./auth/edgeIdentity";
import type { Env } from "./env";
import type { InboundAnswer } from "./inbound/ingest";
import { serveInboundAttachment, serveInboundEmail } from "./inbound/serve";

export { handleSweepBatch, runBackgroundCrons } from "./background/sweeps";
export { UserVault } from "./vault/userVault";

// The backend half of the Worker (src/index.ts wires it in): the API, MCP
// and app API app, the edge's identity lookup, Save by email, and the crons
// and sweeps.

const app = createApp();

/**
 * The backend as the edge proxy (src/edge/apiProxy.ts) calls it: API, MCP,
 * app API and Polar's webhooks, and who the edge charges a request's rate
 * limits to (src/backend/auth/edgeIdentity.ts).
 */
export const backendEdge = (env: Env, ctx: ExecutionContext) => ({
  fetch: async (request: Request): Promise<Response> =>
    await app.fetch(request, env, ctx),
  identity: async (lookup: unknown): Promise<string | null> =>
    await resolveEdgeIdentity(env, lookup),
});

/**
 * Save by email (src/backend/inbound), as the email handler (src/email)
 * calls it: an email or a stored attachment in, an HTTP status and body out.
 */
export const backendInbound = (env: Env) => ({
  attachment: async (request: unknown): Promise<InboundAnswer> =>
    await serveInboundAttachment(env, request),
  ingest: async (payload: unknown): Promise<InboundAnswer> =>
    await serveInboundEmail(env, payload),
});
