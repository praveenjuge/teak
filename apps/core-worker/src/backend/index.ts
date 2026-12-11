import type { InboundAnswer } from "../email/ingest";
import { serveInboundAttachment, serveInboundEmail } from "../email/serve";
import { createApp } from "./app";
import { type EdgeHandoff, handOff } from "./auth/edgeHandoff";
import {
  authorizedCaller,
  type V1Caller,
  type V1Refusal,
} from "./auth/v1Caller";
import type { WorkosResource } from "./auth/workosConnectTokens";
import { runRejectingAsThrown } from "./background/causeMessage";
import type { Env } from "./env";

export { handleSweepBatch, runCrons } from "./background/sweeps";
export { UserVault } from "./vault/userVault";

// The backend half of the Worker (src/index.ts wires it in): the API, MCP
// and app API app, the caller check the edge limits by, Save by email, and
// the crons and sweeps.

const app = createApp();

/**
 * The backend as the edge proxy (src/edge/apiProxy.ts) calls it: API, MCP,
 * app API and Polar's webhooks, each with what the edge settled about it,
 * and the caller check (`authorizeV1`) the edge charges its limits by.
 */
export const backendEdge = (env: Env, ctx: ExecutionContext) => ({
  authorize: (
    request: Request,
    resource: WorkosResource
  ): Promise<V1Caller | V1Refusal> =>
    runRejectingAsThrown(authorizedCaller(env, request, resource)),
  fetch: async (request: Request, handoff?: EdgeHandoff): Promise<Response> => {
    if (handoff) {
      handOff(request, handoff);
    }
    return await app.fetch(request, env, ctx);
  },
});

/**
 * Save by email's backend half (src/email/serve.ts), as the email handler (src/email/index.ts)
 * calls it: an email or a stored attachment in, an HTTP status and body out.
 */
export const backendInbound = (env: Env) => ({
  attachment: async (request: unknown): Promise<InboundAnswer> =>
    await serveInboundAttachment(env, request),
  ingest: async (payload: unknown): Promise<InboundAnswer> =>
    await serveInboundEmail(env, payload),
});
