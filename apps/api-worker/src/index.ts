import { WorkerEntrypoint } from "cloudflare:workers";
import { createApp } from "./app";
import { runAccountCopy } from "./copy/run";
import type { Env } from "./env";
import { asShadowRead } from "./shadow/caller";
import { refreshShadowCopies } from "./shadow/freshness";
import {
  noteShadowWrite,
  runShadowRead,
  type ShadowReadInput,
} from "./shadow/shadowReads";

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

export default {
  fetch: app.fetch,
  scheduled(_controller, env, ctx) {
    // Keeps each shadowed account's copy recent (src/shadow/freshness.ts).
    ctx.waitUntil(refreshShadowCopies(env, runAccountCopy));
  },
} satisfies ExportedHandler<Env>;
