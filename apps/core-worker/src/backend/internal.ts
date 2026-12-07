import { createHash, timingSafeEqual } from "node:crypto";
import { and, asc, eq, gt, isNull } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { Hono, type MiddlewareHandler } from "hono";
import { devSeedRoutes } from "./devSeed/routes";
import type { Env } from "./env";
import * as globalSchema from "./global/schema";
import { listBackups } from "./vault/backup";
import { vaultFor } from "./vault/userVault";

// Operator routes: not part of the API, not in its OpenAPI document. They
// answer 404 unless TEAK_API_ADMIN_TOKEN is set, and then only to that
// token, so a deploy can't open them by accident.

interface InternalEnv {
  Bindings: Env;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

const requireAdmin: MiddlewareHandler<InternalEnv> = async (c, next) => {
  const { env } = c;
  const expected = env.TEAK_API_ADMIN_TOKEN;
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

/**
 * A time to recover to, as ms or an ISO date: undefined when none is given,
 * null when it isn't a time.
 */
const recoveryTime = (value: unknown): number | undefined | null => {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  let at = Number.NaN;
  if (typeof value === "number") {
    at = value;
  } else if (typeof value === "string") {
    at = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  }
  return Number.isFinite(at) ? at : null;
};

/** Point-in-time recovery reaches back 30 days. */
const RECOVERY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

const outsideRecoveryWindow = (at: number | undefined) =>
  at !== undefined && (at > Date.now() || at < Date.now() - RECOVERY_WINDOW_MS);

/** Why the account's vault can't be restored: gone, or being deleted. */
const accountRefusal = async (
  env: Env,
  teakUserId: string
): Promise<string | null> => {
  const [owner] = await drizzle(env.GLOBAL_DB, { schema: globalSchema })
    .select({
      deletedAt: globalSchema.users.deletedAt,
      deletionStartedAt: globalSchema.users.deletionStartedAt,
    })
    .from(globalSchema.users)
    .where(eq(globalSchema.users.teakUserId, teakUserId))
    .limit(1);
  if (!owner) {
    return "No such account";
  }
  return owner.deletedAt !== null || owner.deletionStartedAt !== null
    ? "The account is deleted or being deleted: restoring would bring its data back"
    : null;
};

export const internalRoutes = () => {
  const routes = new Hono<InternalEnv>();
  routes.use("*", requireAdmin);

  /** The account's vault backups in `VAULT_BACKUPS`, oldest first. */
  routes.get("/accounts/:userId/backups", async (c) => {
    const userId = c.req.param("userId");
    if (!TEAK_USER_ID.test(userId)) {
      return c.json({ code: "INVALID", error: "Not a Teak user ID" }, 400);
    }
    if (!c.env.VAULT_BACKUPS) {
      return c.json({ code: "UNAVAILABLE", error: "No backup bucket" }, 503);
    }
    return c.json(
      { backups: await listBackups(c.env.VAULT_BACKUPS, userId) },
      200
    );
  });

  /** Backs up the account's vault now, as the nightly sweep does. */
  routes.post("/accounts/:userId/backups", async (c) => {
    const userId = c.req.param("userId");
    if (!TEAK_USER_ID.test(userId)) {
      return c.json({ code: "INVALID", error: "Not a Teak user ID" }, 400);
    }
    if (!c.env.VAULT_BACKUPS) {
      return c.json({ code: "UNAVAILABLE", error: "No backup bucket" }, 503);
    }
    const backup = await vaultFor(c.env, userId).backUp(userId, {
      always: true,
    });
    return backup
      ? c.json(backup, 201)
      : c.json({ code: "REFUSED", error: "The account is being deleted" }, 409);
  });

  /**
   * Puts the account's vault back as one of its backups has it. Answers
   * what went back and `undo`, the recovery bookmark from just before. A
   * backup it won't use is 409; one it can't fetch, a server error.
   */
  routes.post("/accounts/:userId/backups/restore", async (c) => {
    const userId = c.req.param("userId");
    const body = (await c.req.json().catch(() => null)) as {
      key?: unknown;
    } | null;
    if (!(TEAK_USER_ID.test(userId) && typeof body?.key === "string")) {
      return c.json({ code: "INVALID", error: "Name the backup's key" }, 400);
    }
    if (!c.env.VAULT_BACKUPS) {
      return c.json({ code: "UNAVAILABLE", error: "No backup bucket" }, 503);
    }
    const refusal = await accountRefusal(c.env, userId);
    if (refusal) {
      return c.json({ code: "REFUSED", error: refusal }, 409);
    }
    const restored = await vaultFor(c.env, userId).restoreFromBackup(
      userId,
      body.key
    );
    if ("refused" in restored) {
      return c.json({ code: "REFUSED", error: restored.refused }, 409);
    }
    console.log("[restore] vault restored from a backup");
    return c.json(restored, 200);
  });

  /** A recovery bookmark for the vault: now, or at `?at=` (ms or ISO). */
  routes.get("/accounts/:userId/bookmark", async (c) => {
    const userId = c.req.param("userId");
    const at = recoveryTime(c.req.query("at"));
    if (!TEAK_USER_ID.test(userId) || at === null) {
      return c.json({ code: "INVALID", error: "Not a user and time" }, 400);
    }
    if (outsideRecoveryWindow(at)) {
      return c.json(
        { code: "INVALID", error: "Pick a time in the last 30 days" },
        400
      );
    }
    try {
      return c.json(
        { bookmark: await vaultFor(c.env, userId).bookmark(at) },
        200
      );
    } catch (error) {
      return c.json({ code: "INVALID", error: (error as Error).message }, 400);
    }
  });

  /**
   * Point-in-time recovery: restores the account's vault to `bookmark`, or
   * to `at` (ms or ISO, the last 30 days), restarts it, and sets search by
   * meaning to catch up. Answers the bookmark it went to and `undo`, which
   * puts it back.
   */
  routes.post("/accounts/:userId/restore", async (c) => {
    const userId = c.req.param("userId");
    const body = (await c.req.json().catch(() => null)) as {
      at?: unknown;
      bookmark?: unknown;
    } | null;
    const at = recoveryTime(body?.at);
    const named = typeof body?.bookmark === "string" ? body.bookmark : null;
    if (!TEAK_USER_ID.test(userId) || (named === null && at === undefined)) {
      return c.json(
        { code: "INVALID", error: "Name a bookmark or a time to restore to" },
        400
      );
    }
    if (at === null || outsideRecoveryWindow(at)) {
      return c.json(
        { code: "INVALID", error: "Pick a time in the last 30 days" },
        400
      );
    }
    const vault = vaultFor(c.env, userId);
    const refusal =
      (await accountRefusal(c.env, userId)) ?? (await vault.restoreRefusal());
    if (refusal) {
      return c.json({ code: "REFUSED", error: refusal }, 409);
    }
    const before = await vault.vectorLedger();
    let bookmark: string;
    let undo: string;
    try {
      bookmark = named ?? (await vault.bookmark(at));
      ({ undo } = await vault.restoreToBookmark(bookmark));
    } catch (error) {
      return c.json({ code: "INVALID", error: (error as Error).message }, 400);
    }
    // The restart ends the vault's current run, so the call itself fails;
    // the next call reaches the vault as restored, or says it wasn't.
    await vault.restart().catch(() => undefined);
    const recovered = await vault.reconcileAfterRecovery(before);
    if (!recovered.applied) {
      return c.json(
        {
          code: "INTERNAL",
          error:
            "The vault didn't restart into the restore, which waits for its next start: send this again to apply it now",
        },
        500
      );
    }
    const { embeddings } = recovered;
    console.log("[restore] vault restored to a bookmark");
    return c.json({ bookmark, embeddings, undo }, 200);
  });

  /**
   * Temporary (Dec 7 2026): counts rows left in each live account's
   * `vault_tasks`, a page of accounts at a time, and with `drain=1` moves
   * them to the outbox. Removed with the table.
   */
  routes.get("/legacy-vault-tasks", async (c) => {
    const after = c.req.query("after") ?? "";
    const limit = Math.min(Number(c.req.query("limit") ?? 50) || 50, 100);
    const drain = c.req.query("drain") === "1";
    const owners = await drizzle(c.env.GLOBAL_DB, { schema: globalSchema })
      .select({ teakUserId: globalSchema.users.teakUserId })
      .from(globalSchema.users)
      .where(
        and(
          isNull(globalSchema.users.deletedAt),
          gt(globalSchema.users.teakUserId, after)
        )
      )
      .orderBy(asc(globalSchema.users.teakUserId))
      .limit(limit);
    const withRows: {
      count: number;
      moved: number;
      owner: boolean;
      teakUserId: string;
    }[] = [];
    let total = 0;
    for (const { teakUserId } of owners) {
      const found = await vaultFor(c.env, teakUserId).legacyVaultTasks(drain);
      total += found.count;
      if (found.count > 0) {
        withRows.push({ teakUserId, ...found });
      }
    }
    return c.json(
      {
        checked: owners.length,
        next: owners.length === limit ? owners.at(-1)?.teakUserId : null,
        total,
        withRows,
      },
      200
    );
  });

  routes.route("/dev", devSeedRoutes());
  return routes;
};
