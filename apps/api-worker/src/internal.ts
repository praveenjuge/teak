import { createHash, timingSafeEqual } from "node:crypto";
import { Hono, type MiddlewareHandler } from "hono";
import type { CopyReport } from "./copy/copyAccount";
import { copySourceConfig, runAccountCopy } from "./copy/run";
import type { Env } from "./env";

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

export type RunCopy = (
  env: Env,
  source: { secret: string; siteUrl: string },
  userId: string
) => Promise<CopyReport>;

export const internalRoutes = (runCopy: RunCopy = runAccountCopy) => {
  const routes = new Hono<InternalEnv>();
  routes.use("*", requireAdmin);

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
    const report = await runCopy(c.env, source, userId);
    console.log("[copy]", {
      userId,
      ok: report.ok,
      tables: report.tables.length,
      differing: report.tables.filter((table) => !table.ok).length,
      ms: report.finishedAt - report.startedAt,
    });
    return c.json(report, 200);
  });
  return routes;
};
