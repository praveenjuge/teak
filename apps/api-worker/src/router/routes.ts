import { isVaultName } from "@teak/files-protocol";
import { Hono } from "hono";
import { copySourceConfig } from "../copy/run";
import type { Env } from "../env";
import type { RunCopy } from "../internal";
import { readAccount } from "./accounts";
import { listConvexAccounts } from "./convex";
import { moveAccount, moveDeps } from "./move";

// The routing table's operator routes, under `/internal` (admin token only):
// the backfill, one account's move, and what the table and its moves say.
// `scripts/teak-api/accounts.ts` calls them.

const BACKFILL_PAGE = 200;
const BACKFILL_PAGES_PER_CALL = 10;

export const routerRoutes = (runCopy: RunCopy) => {
  const routes = new Hono<{ Bindings: Env }>();

  /**
   * Records every Convex account the table doesn't know as `convex`, a few
   * pages a call: answers the cursor to send next, null once done. Rows that
   * exist are left alone, so it runs again safely.
   */
  routes.post("/router/backfill", async (c) => {
    const source = copySourceConfig(c.env);
    if (!source) {
      return c.json(
        { code: "UNAVAILABLE", error: "No Convex deployment" },
        503
      );
    }
    const body = (await c.req.json().catch(() => ({}))) as {
      cursor?: unknown;
    };
    let cursor = typeof body.cursor === "string" ? body.cursor : null;
    let seen = 0;
    let added = 0;
    const anomalies: string[] = [];
    for (let page = 0; page < BACKFILL_PAGES_PER_CALL; page += 1) {
      const result = await listConvexAccounts(source, cursor, BACKFILL_PAGE);
      const now = Date.now();
      const inserts = result.accounts.flatMap((account) => {
        seen += 1;
        // A moved account has its row from its move; one without is odd.
        if (account.moved) {
          anomalies.push(account.teakUserId);
          return [];
        }
        return [
          c.env.GLOBAL_DB.prepare(
            "INSERT INTO accounts (teak_user_id, workos_user_id, backend, created_at, updated_at) VALUES (?, ?, 'convex', ?, ?) ON CONFLICT DO NOTHING"
          ).bind(account.teakUserId, account.workosUserId, now, now),
        ];
      });
      if (inserts.length) {
        const results = await c.env.GLOBAL_DB.batch(inserts);
        added += results.reduce((sum, r) => sum + (r.meta.changes ?? 0), 0);
      }
      cursor = result.isDone ? null : result.continueCursor;
      if (!cursor) {
        break;
      }
    }
    if (anomalies.length) {
      const known = await Promise.all(
        anomalies.map((id) => readAccount(c.env.GLOBAL_DB, id))
      );
      const missing = anomalies.filter((_, index) => !known[index]);
      if (missing.length) {
        console.warn("[router] moved on Convex but not in the table", {
          missing,
        });
      }
    }
    console.log("[router] backfill", { seen, added, done: cursor === null });
    return c.json({ added, cursor, done: cursor === null, seen }, 200);
  });

  /**
   * Moves one account to teak-api (src/router/move.ts), or finishes a move
   * that committed. Answers when it is done, with every step it ran: about a
   * minute plus the copy.
   */
  routes.post("/accounts/:userId/move", async (c) => {
    const userId = c.req.param("userId");
    if (!isVaultName(userId)) {
      return c.json({ code: "INVALID", error: "Not a Teak user ID" }, 400);
    }
    const source = copySourceConfig(c.env);
    if (!source) {
      return c.json(
        { code: "UNAVAILABLE", error: "No Convex deployment" },
        503
      );
    }
    const result = await moveAccount(moveDeps(c.env, source, runCopy), userId);
    return c.json(result, result.outcome === "moved" ? 200 : 409);
  });

  /** The account's row, and its latest moves with their steps. */
  routes.get("/accounts/:userId/route", async (c) => {
    const userId = c.req.param("userId");
    if (!isVaultName(userId)) {
      return c.json({ code: "INVALID", error: "Not a Teak user ID" }, 400);
    }
    const db = c.env.GLOBAL_DB;
    const account = await readAccount(db, userId);
    const { results: moves } = await db
      .prepare(
        "SELECT id, started_at, heartbeat_at, finished_at, outcome, error FROM account_moves WHERE teak_user_id = ? ORDER BY started_at DESC LIMIT 5"
      )
      .bind(userId)
      .all<{ id: string }>();
    const withSteps = await Promise.all(
      moves.map(async (move) => ({
        ...move,
        steps: (
          await db
            .prepare(
              "SELECT step, outcome, detail, at FROM account_move_steps WHERE move_id = ? ORDER BY id"
            )
            .bind(move.id)
            .all<{ detail: string | null }>()
        ).results.map((step) => ({
          ...step,
          detail: step.detail ? JSON.parse(step.detail) : null,
        })),
      }))
    );
    return c.json({ account, moves: withSteps }, 200);
  });

  return routes;
};
