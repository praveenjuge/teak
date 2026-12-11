import { decodeRequest } from "@teak/api/issues";
import { decodeV1Query } from "@teak/api/requestCheck";
import type { AppApiFunctionName } from "@teak/shared/appApiContract";
import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import type { Schema } from "effect";
import type { z } from "zod";
import type { ReadContext } from "../context";
import { APP_READS } from "../registry";
import {
  type V1Answer,
  type V1Call,
  V1Error,
  type V1Read,
  v1Json,
} from "./envelope";

// `/v1` operations answered by the same handler as an app function: one
// implementation, two routes. The app API keeps its old shapes for the
// native builds already shipped; `/v1` answers the public shape, where a
// document's `_id` is `id` and `_creationTime` is `createdAt`.

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * A handler's result in the public shape: `_id` becomes `id`, and
 * `_creationTime` becomes `createdAt` unless the document has its own.
 */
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

/** A zod failure as the API's 400: the first issue, with its path. */
export const invalidInput = (error: z.ZodError) => {
  const [issue] = error.issues;
  const path = issue?.path.length ? `\`${issue.path.join(".")}\`: ` : "";
  return new V1Error(
    400,
    "INVALID_INPUT",
    `${path}${issue?.message ?? "Invalid input"}`
  );
};

/** `input` checked against `schema`, or the API's 400. */
export const parseInput = <S extends z.ZodType>(
  schema: S,
  input: unknown
): z.infer<S> => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw invalidInput(parsed.error);
  }
  return parsed.data;
};

/** A request checked against its `@teak/api` schema, or the API's 400. */
export const decodeInput = <A>(
  schema: Schema.Decoder<A>,
  input: unknown
): A => {
  const decoded = decodeRequest(schema, input);
  if ("error" in decoded) {
    throw new V1Error(400, "INVALID_INPUT", decoded.error);
  }
  return decoded.value;
};

export interface AppBacked<C> {
  /** The handler's arguments, from the call's path, query and body. */
  input?: (call: C) => Record<string, unknown>;
  /** The answer, from the handler's result in the public shape. */
  output?: (result: Json, call: C) => V1Answer;
}

const ok = (result: Json): V1Answer => v1Json(200, result);

/** A `/v1` read run by an app read's handler. */
export const appBackedRead =
  (
    fn: AppApiFunctionName,
    { input = () => ({}), output = ok }: AppBacked<V1Call> = {}
  ): V1Read =>
  async (ctx: ReadContext, call: V1Call) => {
    const read = APP_READS[fn];
    if (!read) {
      throw new Error(`the backend has no read ${fn}`);
    }
    const args = parseInput(read.args, input(call));
    return output(publicShape(await read.run(ctx, args)), call);
  };

/**
 * The query as the operation's `@teak/api` schema decodes it, or the API's
 * 400: the same decoding, and the same refusal, as the `/v1` contract's.
 */
export const contractQuery = (
  id: PublicApiOperationId,
  query: URLSearchParams
): Record<string, unknown> => {
  const decoded = decodeV1Query(id, query);
  if ("refusal" in decoded) {
    throw new V1Error(400, decoded.refusal.code, decoded.refusal.error);
  }
  return decoded.value;
};

/** `?cursor=` and `?limit=`, decoded, as the app's pagination options. */
export const pageArgs = (
  id: PublicApiOperationId,
  query: URLSearchParams,
  defaultLimit = 50
) => {
  const { cursor, limit } = contractQuery(id, query) as {
    cursor?: string;
    limit?: number;
  };
  return {
    paginationOpts: { cursor: cursor ?? null, numItems: limit ?? defaultLimit },
  };
};

/** A handler's `{ page, isDone, continueCursor }` as the API's page. */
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
