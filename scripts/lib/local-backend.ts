import { Effect, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

/**
 * The local stacks' token for the backend's `/internal` routes (the dev
 * seeds). A local value only: the deployed Worker has none unless one is
 * put. Kept apart from `dev/local-stack/coreWorker.ts` so E2E specs, which
 * load under Node, can read it.
 */
export const LOCAL_ADMIN_TOKEN = "teak-local-admin-token-0001";

export interface DevSeedRequest {
  /** An http(s) origin some packs point their links at (`dead-links`). */
  origin?: string;
  /** A seed pack the backend knows (apps/core-worker/src/backend/devSeed/packs.ts). */
  pack: string;
  /** Which page of a paged pack (`ordering`); 0 by default. */
  page?: number;
  workosUserId: string;
}

const SeedAnswer = Schema.Struct({
  cards: Schema.optional(Schema.Number),
  error: Schema.optional(Schema.String),
  status: Schema.optional(Schema.Literals(["already_seeded", "seeded"])),
});

/** The backend refused to seed a pack. */
export class SeedRefused extends Schema.TaggedError<SeedRefused>()(
  "SeedRefused",
  { message: Schema.String }
) {}

/**
 * Seeds a dev pack into a local account through the backend's
 * `POST /internal/dev/seed`, which a local stack alone answers. The account
 * must exist: sign in with it once first (`waitForTeakAccount`).
 */
export const seedPack = Effect.fn("seedPack")(function* (
  apiOrigin: string,
  request: DevSeedRequest
) {
  const http = yield* HttpClient.HttpClient;
  const refused = (message: string) =>
    new SeedRefused({ message: `Seeding ${request.pack} ${message}` });
  const response = yield* http
    .execute(
      HttpClientRequest.post(
        `${apiOrigin.replace(/\/$/u, "")}/internal/dev/seed`
      ).pipe(
        HttpClientRequest.bearerToken(LOCAL_ADMIN_TOKEN),
        HttpClientRequest.bodyJsonUnsafe(request)
      )
    )
    .pipe(Effect.mapError((error) => refused(`failed: ${error.message}`)));
  const body = yield* response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(SeedAnswer)),
    Effect.orElseSucceed((): typeof SeedAnswer.Type => ({}))
  );
  if (!(response.status >= 200 && response.status < 300 && body.status)) {
    return yield* refused(
      `answered ${response.status}: ${body.error ?? "no error given"}`
    );
  }
  return { cards: body.cards ?? 0, status: body.status };
});

/** The Promise form of {@link seedPack}. */
export const seedDevPack = (
  apiOrigin: string,
  request: DevSeedRequest
): Promise<{ cards: number; status: "already_seeded" | "seeded" }> =>
  Effect.runPromise(
    seedPack(apiOrigin, request).pipe(Effect.provide(FetchHttpClient.layer))
  );
