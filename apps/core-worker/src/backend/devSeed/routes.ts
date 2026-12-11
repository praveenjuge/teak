import { and, eq, isNull } from "drizzle-orm";
import { Effect, Option, Schema } from "effect";
import { Hono } from "hono";
import { fromPromise } from "../../boundary/entry";
import { handle } from "../../boundary/route";
import { GlobalDatabase, Vaults } from "../../services";
import type { Env } from "../env";
import { users } from "../global/schema";
import { findSeedPack, isLocalDevWorker, unknownPackMessage } from "./packs";

// `POST /internal/dev/seed`: seeds a dev pack into the account of a WorkOS
// user, on a local stack only (`isLocalDevWorker`). Mounted under the
// admin-token-gated `/internal` routes.

const SeedBody = Schema.Struct({
  workosUserId: Schema.String.check(Schema.isBetweenLength(1, 128)),
  pack: Schema.String.check(Schema.isBetweenLength(1, 64)),
  page: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 }))
  ),
  origin: Schema.optional(
    Schema.String.check(
      Schema.makeFilter(
        (value) => URL.canParse(value) && /^https?:\/\//u.test(value),
        { expected: "an http(s) URL" }
      )
    )
  ),
});

/** The live account linked to a WorkOS user, from D1 `users`. */
const accountFor = (workosUserId: string) =>
  GlobalDatabase.use((global) =>
    global.query((db) =>
      db
        .select({ teakUserId: users.teakUserId })
        .from(users)
        .where(
          and(eq(users.workosUserId, workosUserId), isNull(users.deletedAt))
        )
        .limit(1)
    )
  ).pipe(
    Effect.map(([owner]) => owner?.teakUserId ?? null),
    Effect.orDie
  );

export const devSeedRoutes = () => {
  const routes = new Hono<{ Bindings: Env }>();

  routes.post(
    "/seed",
    handle<{ Bindings: Env }>((c) =>
      Effect.gen(function* () {
        if (!isLocalDevWorker(c.env)) {
          return c.json(
            {
              code: "FORBIDDEN",
              error:
                "Dev seeding runs only on a local stack: WORKOS_API_BASE_URL on a WorkOS emulator.",
            },
            403
          );
        }
        const parsed = Schema.decodeUnknownOption(SeedBody)(
          yield* fromPromise(() => c.req.json().catch(() => null))
        );
        if (Option.isNone(parsed)) {
          return c.json(
            {
              code: "INVALID",
              error:
                "Expected { workosUserId: string, pack: string, page?: number, origin?: http(s) URL }",
            },
            400
          );
        }
        const { workosUserId, pack, page = 0, origin } = parsed.value;
        if (!findSeedPack(pack)) {
          return c.json({ code: "INVALID", error: unknownPackMessage() }, 400);
        }
        const teakUserId = yield* accountFor(workosUserId);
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
        const result = yield* Vaults.use((vaults) =>
          vaults.call(teakUserId, (vault) =>
            vault.runDevSeed(teakUserId, {
              pack,
              page,
              ...(origin ? { origin } : {}),
            })
          )
        );
        return c.json(result, 200);
      })
    )
  );

  return routes;
};
