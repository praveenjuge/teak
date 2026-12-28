import { Effect } from "effect";
import type { InboundAnswer } from "../email/ingest";
import { serveInboundAttachment, serveInboundEmail } from "../email/serve";
import { noteCaller } from "../telemetry/requestTiming";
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

export { runCrons } from "./background/sweeps";
export { UserVault } from "./vault/userVault";

// The backend half of the Worker (src/index.ts wires it in): the API, MCP
// and app socket routes, the caller check the edge limits by, Save by email, and
// the crons and sweeps.

const app = createApp();

/**
 * The backend as the edge proxy (src/edge/apiProxy.ts) calls it: API, MCP,
 * the app sockets and Polar's webhooks, each with what the edge settled about it,
 * and the caller check (`authorizeV1`) the edge charges its limits by.
 */
export const backendEdge = (env: Env, ctx: ExecutionContext) => ({
  authorize: (
    request: Request,
    resource: WorkosResource
  ): Promise<V1Caller | V1Refusal> =>
    runRejectingAsThrown(
      authorizedCaller(env, request, resource).pipe(
        Effect.tap((caller) =>
          Effect.sync(() =>
            noteCaller(
              ctx,
              "teakUserId" in caller ? caller.cardSource : undefined
            )
          )
        )
      )
    ),
  fetch: (request: Request, handoff?: EdgeHandoff): Promise<Response> => {
    if (handoff) {
      handOff(request, handoff);
    }
    return app.fetch(request, env, ctx);
  },
});

export const backendInbound = (env: Env) => ({
  attachment: (request: unknown): Promise<InboundAnswer> =>
    serveInboundAttachment(env, request),
  ingest: (payload: unknown): Promise<InboundAnswer> =>
    serveInboundEmail(env, payload),
});
