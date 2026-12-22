import type { AppApiFunctionName } from "@teak/api/appApi/contract";
import type { PublicApiOperationId } from "@teak/api/contract";
import { decodeRequest } from "@teak/api/issues";
import { decodeV1Query } from "@teak/api/requestCheck";
import { Effect, type Schema } from "effect";
import { appOutcome } from "../appApi";
import type { ReadContext } from "../context";
import { APP_READS } from "../registry";
import { type V1Answer, type V1Call, V1Error, v1Json } from "./envelope";

// `/v1` operations answered by the same handler as an app function: one
// implementation, two routes. The app API keeps its old shapes for the
// native builds already shipped; `/v1` answers the public shape, where a
// document's `_id` is `id` and `_creationTime` is `createdAt`.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export const publicShape = (value: unknown): Json => {
  if (Array.isArray(value)) {
    return value.map(publicShape);
  }
  if (value === null || typeof value !== "object") {
    return (value ?? null) as Json;
  }
  const record = value as Record<string, unknown>;
  const shaped: Record<string, Json> = {};
  for (const [key, field] of Object.entries(record)) {
    if (field === undefined) {
      continue;
    }
    if (key === "_id") {
      shaped.id = publicShape(field);
    } else if (key === "_creationTime") {
      if (!("createdAt" in record)) {
        shaped.createdAt = publicShape(field);
      }
    } else {
      shaped[key] = publicShape(field);
    }
  }
  return shaped;
};

/** A request checked against its `@teak/api` schema, or the API's 400. */
export const decodeInput = <A>(
  schema: Schema.Decoder<A>,
  input: unknown
): Effect.Effect<A, V1Error> =>
  Effect.suspend(() => {
    const decoded = decodeRequest(schema, input);
    return "error" in decoded
      ? Effect.fail(new V1Error(400, "INVALID_INPUT", decoded.error))
      : Effect.succeed(decoded.value);
  });

type Fields = Record<string, unknown>;

export interface AppBacked<C> {
  /** The app function's arguments, or the request's refusal. */
  input?: (call: C) => Fields | Effect.Effect<Fields, V1Error>;
  output?: (result: Json, call: C) => V1Answer;
}

export const givenInput = (
  given: Fields | Effect.Effect<Fields, V1Error>
): Effect.Effect<Fields, V1Error> =>
  Effect.isEffect(given) ? given : Effect.succeed(given);

const ok = (result: Json): V1Answer => v1Json(200, result);

export const appBackedRead =
  (
    fn: AppApiFunctionName,
    { input = () => ({}), output = ok }: AppBacked<V1Call> = {}
  ) =>
  (ctx: ReadContext, call: V1Call): Effect.Effect<V1Answer, unknown> =>
    Effect.gen(function* () {
      const read = APP_READS[fn];
      if (!read) {
        return yield* Effect.die(new Error(`the backend has no read ${fn}`));
      }
      const args = yield* decodeInput(
        read.args,
        yield* givenInput(input(call))
      );
      const result = yield* appOutcome(() => read.run(ctx, args));
      return output(publicShape(result), call);
    }).pipe(Effect.withSpan("appBackedRead", { attributes: { fn } }));

/**
 * The query as the operation's `@teak/api` schema decodes it, or the API's
 * 400: the same decoding, and the same refusal, as the `/v1` contract's.
 */
export const contractQuery = (
  id: PublicApiOperationId,
  query: URLSearchParams
): Effect.Effect<Record<string, unknown>, V1Error> =>
  Effect.suspend(() => {
    const decoded = decodeV1Query(id, query);
    return "refusal" in decoded
      ? Effect.fail(
          new V1Error(400, decoded.refusal.code, decoded.refusal.error)
        )
      : Effect.succeed(decoded.value);
  });

export const pageArgs = Effect.fnUntraced(function* (
  id: PublicApiOperationId,
  query: URLSearchParams,
  defaultLimit = 50
) {
  const { cursor, limit } = (yield* contractQuery(id, query)) as {
    cursor?: string;
    limit?: number;
  };
  return {
    paginationOpts: { cursor: cursor ?? null, numItems: limit ?? defaultLimit },
  };
});

export const pageAnswer = (result: unknown): V1Answer => {
  const { page, isDone, continueCursor } = result as {
    continueCursor: string | null;
    isDone: boolean;
    page: unknown[];
  };
  return v1Json(200, {
    items: page,
    pageInfo: { hasMore: !isDone, nextCursor: isDone ? null : continueCursor },
  });
};
