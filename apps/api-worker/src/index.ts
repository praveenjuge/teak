import { WorkerEntrypoint } from "cloudflare:workers";
import { isVaultName, type WorkflowRpcResponse } from "@teak/files-protocol";
import { createApp } from "./app";
import { resolveEdgeIdentity } from "./auth/edgeIdentity";
import { handleSweepBatch, runBackgroundCrons } from "./background/sweeps";
import type { Env } from "./env";
import type { InboundAnswer } from "./inbound/ingest";
import { serveInboundAttachment, serveInboundEmail } from "./inbound/serve";
import { vaultFor } from "./vault/userVault";

export { UserVault } from "./vault/userVault";

const app = createApp();

/**
 * The app, for the Core Worker's edge proxy (API, MCP and Polar's webhooks)
 * over the `TEAK_API_EDGE` service binding: never on the internet.
 */
export class EdgeRouter extends WorkerEntrypoint<Env> {
  override async fetch(request: Request): Promise<Response> {
    return await app.fetch(request, this.env, this.ctx);
  }

  /** Who the edge charges a request's rate limits to (src/auth/edgeIdentity.ts). */
  async identity(lookup: unknown): Promise<string | null> {
    return await resolveEdgeIdentity(this.env, lookup);
  }
}

/**
 * teak-api's workflow gateway (src/background/gateway.ts), for the Core
 * Worker's runs over the `TEAK_API_GATEWAY` service binding: never on the
 * internet. Each call runs in the vault of the account the run belongs to.
 */
export class WorkflowGateway extends WorkerEntrypoint<Env> {
  async call(vault: string, payload: unknown): Promise<WorkflowRpcResponse> {
    if (!isVaultName(vault)) {
      return { error: { message: "Invalid vault" }, ok: false };
    }
    return await vaultFor(this.env, vault).serveGateway(vault, payload);
  }
}

/**
 * Save by email (src/inbound), for the Core Worker's email handler over the
 * `TEAK_API_INBOUND` service binding: never on the internet. It hands over
 * what it posts to Convex's `/inbound/email` and `/inbound/email/attachments`
 * and gets their answers back.
 */
export class InboundEmail extends WorkerEntrypoint<Env> {
  async ingest(payload: unknown): Promise<InboundAnswer> {
    return await serveInboundEmail(this.env, payload);
  }

  async attachment(request: unknown): Promise<InboundAnswer> {
    return await serveInboundAttachment(this.env, request);
  }
}

export default {
  fetch: app.fetch,
  scheduled(controller, env, ctx) {
    // Background crons and sweeps.
    ctx.waitUntil(runBackgroundCrons(env, controller.scheduledTime));
  },
  queue: (batch, env) => handleSweepBatch(batch, env),
} satisfies ExportedHandler<Env>;
