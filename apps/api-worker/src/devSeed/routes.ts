import { Hono } from "hono";
import { z } from "zod";
import type { Env } from "../env";
import { vaultFor } from "../vault/userVault";
import { findSeedPack, isLocalDevWorker, unknownPackMessage } from "./packs";

// `POST /internal/dev/seed`: seeds a dev pack into the account of a WorkOS
// user, on a local teak-api only (`isLocalDevWorker`). Mounted under the
// admin-token-gated `/internal` routes (src/internal.ts).

const SeedBody = z.strictObject({
  workosUserId: z.string().min(1).max(128),
  pack: z.string().min(1).max(64),
  page: z.number().int().min(0).max(1000).optional(),
  origin: z
    .string()
    .url()
    .refine((value) => /^https?:\/\//u.test(value), "an http(s) URL")
    .optional(),
});

/** The live account linked to a WorkOS user, from D1 `users`. */
const accountFor = async (db: D1Database, workosUserId: string) =>
  (
    await db
      .prepare(
        "SELECT teak_user_id FROM users WHERE workos_user_id = ? AND deleted_at IS NULL LIMIT 1"
      )
      .bind(workosUserId)
      .first<{ teak_user_id: string }>()
  )?.teak_user_id ?? null;

export const devSeedRoutes = () => {
  const routes = new Hono<{ Bindings: Env }>();

  routes.post("/seed", async (c) => {
    if (!isLocalDevWorker(c.env)) {
      return c.json(
        {
          code: "FORBIDDEN",
          error:
            "Dev seeding runs only on a local teak-api: TEAK_API_SERVES_WRITES=true and WORKOS_API_BASE_URL on a WorkOS emulator.",
        },
        403
      );
    }
    const parsed = SeedBody.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json(
        {
          code: "INVALID",
          error:
            "Expected { workosUserId: string, pack: string, page?: number, origin?: http(s) URL }",
        },
        400
      );
    }
    const { workosUserId, pack, page = 0, origin } = parsed.data;
    if (!findSeedPack(pack)) {
      return c.json({ code: "INVALID", error: unknownPackMessage() }, 400);
    }
    const teakUserId = await accountFor(c.env.GLOBAL_DB, workosUserId);
    if (!teakUserId) {
      return c.json(
        {
          code: "NOT_FOUND",
          error:
            "No Teak account for that WorkOS user yet; sign in with it once to create it.",
        },
        404
      );
    }
    const result = await vaultFor(c.env, teakUserId).runDevSeed(teakUserId, {
      pack,
      page,
      ...(origin ? { origin } : {}),
    });
    return c.json(result, 200);
  });

  return routes;
};
