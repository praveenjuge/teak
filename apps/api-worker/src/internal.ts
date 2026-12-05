import { createHash, timingSafeEqual } from "node:crypto";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { CopyRefusedError, type CopyReport } from "./copy/copyAccount";
import { copySourceConfig, runAccountCopy } from "./copy/run";
import { globalStore } from "./copy/store";
import { codecFor, copySpec } from "./copy/tables";
import { devSeedRoutes } from "./devSeed/routes";
import type { Env } from "./env";
import { routerRoutes } from "./router/routes";
import { asShadowRead } from "./shadow/caller";
import { CopyRunningError, copyAndRecord } from "./shadow/freshness";
import {
  runShadowRead,
  type ShadowReadInput,
  shadowSummary,
} from "./shadow/shadowReads";
import { vaultFor } from "./vault/userVault";

// Operator routes: not part of the API, not in its OpenAPI document. They
// answer 404 unless TEAK_API_ADMIN_TOKEN is set, and then only to that
// token, so a deploy can't open them by accident.

interface InternalEnv {
  Bindings: Env;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

const requireAdmin: MiddlewareHandler<InternalEnv> = async (c, next) => {
  const expected = c.env.TEAK_API_ADMIN_TOKEN;
  if (!expected) {
    return c.json({ code: "NOT_FOUND", error: "No such route" }, 404);
  }
  const header = c.req.header("Authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!(token && timingSafeEqual(digest(token), digest(expected)))) {
    return c.json(
      { code: "UNAUTHENTICATED", error: "Admin token needed" },
      401
    );
  }
  await next();
};

/**
 * Teak user IDs are `teak_<id>` (older ones other plain IDs). A name with a
 * leading `__` is a probe vault (`__healthz__`), never a user's.
 */
const TEAK_USER_ID = /^(?!__)[A-Za-z0-9_-]{1,128}$/;

/** A shadow read as the edge hands it over (`ShadowReadInput`). */
const ShadowReadBody = z.object({
  at: z.number(),
  authorization: z.string().nullable(),
  body: z.string().nullable(),
  convex: z.object({ body: z.string().nullable(), status: z.number().int() }),
  method: z.string(),
  path: z.string().startsWith("/"),
  search: z.string(),
  teakUserId: z.string().regex(TEAK_USER_ID),
});

export type RunCopy = (
  env: Env,
  source: { secret: string; siteUrl: string },
  userId: string,
  /** A move's own copy names the move (src/router/move.ts). */
  options?: { moveId?: string }
) => Promise<CopyReport>;

/** Runs a request on teak-api's own routes with this env. */
export type FetchApp = (request: Request, env: Env) => Promise<Response>;

export const internalRoutes = (
  runCopy: RunCopy = runAccountCopy,
  fetchApp?: FetchApp
) => {
  const routes = new Hono<InternalEnv>();
  routes.use("*", requireAdmin);

  /**
   * Runs one shadow read on demand: the same comparison the edge proxy's
   * hand-off runs (src/shadow), recorded the same way, answered with what
   * it found. For checking teak-api against Convex outside the edge.
   */
  routes.post("/shadow/reads", async (c) => {
    if (!fetchApp) {
      return c.json({ code: "UNAVAILABLE", error: "No app to run reads" }, 503);
    }
    const parsed = ShadowReadBody.safeParse(
      await c.req.json().catch(() => null)
    );
    if (!parsed.success) {
      return c.json({ code: "INVALID", error: "Not a shadow read" }, 400);
    }
    const input: ShadowReadInput = parsed.data;
    const result = await runShadowRead(
      c.env,
      (request, teakUserId) =>
        fetchApp(asShadowRead(request, teakUserId), c.env),
      input
    );
    return result
      ? c.json(result, 200)
      : c.json({ code: "INVALID", error: "Not a read teak-api shadows" }, 400);
  });

  /** What the shadow found since `since` (ms): counts by outcome and route, and the latest differences. */
  routes.get("/shadow/summary", async (c) => {
    const since = Number(c.req.query("since") ?? Date.now() - 24 * 60 * 60_000);
    if (!Number.isFinite(since)) {
      return c.json(
        { code: "INVALID", error: "`since` must be a time in ms" },
        400
      );
    }
    return c.json(await shadowSummary(c.env.GLOBAL_DB, since), 200);
  });

  /**
   * Every document a user has in one copied Convex table, in their vault or
   * D1, as the copy reads it back: what `scripts/dev/compare-writes.ts`
   * compares with Convex.
   */
  routes.get("/accounts/:userId/documents/:table", async (c) => {
    const userId = c.req.param("userId");
    const spec = copySpec(c.req.param("table"));
    if (!(TEAK_USER_ID.test(userId) && spec)) {
      return c.json({ code: "INVALID", error: "Not a copied table" }, 400);
    }
    const docs =
      spec.home === "vault"
        ? await vaultFor(c.env, userId).copyDocuments(spec.convex)
        : await globalStore.documents(c.env.GLOBAL_DB, {
            codec: codecFor(spec),
            userId,
            where: spec.scope.where,
          });
    return c.json({ docs }, 200);
  });

  /**
   * Copies a user's rows from Convex into their vault and D1, and answers
   * the check of every table. Convex is only read; run it again any time.
   */
  routes.post("/accounts/:userId/copy", async (c) => {
    const userId = c.req.param("userId");
    if (!TEAK_USER_ID.test(userId)) {
      return c.json({ code: "INVALID", error: "Not a Teak user ID" }, 400);
    }
    const source = copySourceConfig(c.env);
    if (!source) {
      return c.json(
        { code: "UNAVAILABLE", error: "No Convex deployment to copy from" },
        503
      );
    }
    let report: CopyReport;
    try {
      report = await copyAndRecord(c.env, source, runCopy, userId);
    } catch (error) {
      if (
        error instanceof CopyRunningError ||
        error instanceof CopyRefusedError
      ) {
        return c.json({ code: "CONFLICT", error: error.message }, 409);
      }
      throw error;
    }
    console.log("[copy]", {
      userId,
      ok: report.ok,
      tables: report.tables.length,
      differing: report.tables.filter((table) => !table.ok).length,
      ms: report.finishedAt - report.startedAt,
    });
    return c.json(report, 200);
  });

  routes.route("/dev", devSeedRoutes());
  routes.route("/", routerRoutes(runCopy));
  return routes;
};
