import { WorkerEntrypoint } from "cloudflare:workers";
import {
  type AccountRoute,
  type AccountRouteKey,
  isVaultName,
  type WorkflowRpcResponse,
} from "@teak/files-protocol";
import { createApp } from "./app";
import { handleSweepBatch, runBackgroundCrons } from "./background/sweeps";
import { runAccountCopy } from "./copy/run";
import type { Env } from "./env";
import type { InboundAnswer } from "./inbound/ingest";
import { serveInboundAttachment, serveInboundEmail } from "./inbound/serve";
import { routeAccount } from "./router/accounts";
import { asShadowRead } from "./shadow/caller";
import { refreshShadowCopies } from "./shadow/freshness";
import {
  noteShadowWrite,
  runShadowRead,
  type ShadowReadInput,
} from "./shadow/shadowReads";
import { vaultFor } from "./vault/userVault";

export { UserVault } from "./vault/userVault";

const app = createApp();

/**
 * The edge proxy's way in for shadow reads (apps/core-worker,
 * src/edge/shadowReads.ts), over a service binding: never on the internet.
 * A read runs on teak-api's own routes as the account the edge authorized.
 */
export class ShadowReads extends WorkerEntrypoint<Env> {
  async shadowRead(input: ShadowReadInput): Promise<void> {
    await runShadowRead(
      this.env,
      async (request, teakUserId) =>
        await app.fetch(asShadowRead(request, teakUserId), this.env, this.ctx),
      input
    );
  }

  async noteWrite(input: { at: number; teakUserId: string }): Promise<void> {
    await noteShadowWrite(this.env.GLOBAL_DB, input);
  }
}

/**
 * The routing table (src/router/accounts.ts) and the app, for the Core
 * Worker's edge proxy, Save by email and Polar's webhooks over the
 * `TEAK_API_EDGE` service binding: never on the internet. `route` answers
 * which backend serves the account a request names; `fetch` runs a request
 * the edge sends here because the answer was teak-api.
 */
export class EdgeRouter extends WorkerEntrypoint<Env> {
  async route(key: AccountRouteKey): Promise<AccountRoute> {
    return await routeAccount(this.env, key);
  }

  override async fetch(request: Request): Promise<Response> {
    return await app.fetch(request, this.env, this.ctx);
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
    // Keeps each shadowed account's copy recent (src/shadow/freshness.ts).
    ctx.waitUntil(refreshShadowCopies(env, runAccountCopy));
    // Background crons and sweeps; nothing where teak-api takes no writes.
    ctx.waitUntil(runBackgroundCrons(env, controller.scheduledTime));
  },
  queue: (batch, env) => handleSweepBatch(batch, env),
} satisfies ExportedHandler<Env>;
