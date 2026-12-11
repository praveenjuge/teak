import { Effect, Option, Schema } from "effect";
import { jsonBody, route } from "../../boundary/router";
import { GlobalDatabase, Vaults } from "../../services";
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
  GlobalDatabase.use(
    ({ sql }) =>
      sql<{
        teakUserId: string;
      }>`SELECT teak_user_id AS "teakUserId" FROM users WHERE workos_user_id = ${workosUserId} AND deleted_at IS NULL LIMIT 1`
  ).pipe(
    Effect.map(([owner]) => owner?.teakUserId ?? null),
    Effect.orDie
  );

export const devSeedRoutes = () => [
  route("POST", "/seed", ({ env, request }) =>
    Effect.gen(function* () {
      if (!isLocalDevWorker(env)) {
        return Response.json(
          {
            code: "FORBIDDEN",
            error:
              "Dev seeding runs only on a local stack: WORKOS_API_BASE_URL on a WorkOS emulator.",
          },
          { status: 403 }
        );
      }
      const parsed = Schema.decodeUnknownOption(SeedBody)(
        yield* jsonBody<unknown>(request)
      );
      if (Option.isNone(parsed)) {
        return Response.json(
          {
            code: "INVALID",
            error:
              "Expected { workosUserId: string, pack: string, page?: number, origin?: http(s) URL }",
          },
          { status: 400 }
        );
      }
      const { workosUserId, pack, page = 0, origin } = parsed.value;
      if (!findSeedPack(pack)) {
        return Response.json(
          { code: "INVALID", error: unknownPackMessage() },
          { status: 400 }
        );
      }
      const teakUserId = yield* accountFor(workosUserId);
      if (!teakUserId) {
        return Response.json(
          {
            code: "NOT_FOUND",
            error:
              "No Teak account for that WorkOS user yet; sign in with it once to create it.",
          },
          { status: 404 }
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
      return Response.json(result, { status: 200 });
    })
  ),
];
