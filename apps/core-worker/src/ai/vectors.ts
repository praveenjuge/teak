import {
  CARD_EMBEDDING_DIMENSIONS,
  CARD_EMBEDDING_MODEL,
  cardEmbeddingDocument,
  cardEmbeddingQuery,
  EMBED_UPSERT_MAX_ITEMS,
  type FilesEmbedUpsertParams,
  type FilesEmbedUpsertResult,
  type FilesVectorDeleteParams,
  type FilesVectorDeleteResult,
  type FilesVectorQueryParams,
  type FilesVectorQueryResult,
  type FilesVectorSimilarParams,
  type FilesVectorSimilarResult,
  isVectorCardType,
  VECTOR_ID_MAX_BYTES,
  VECTOR_NAMESPACE_MAX_BYTES,
  VECTOR_QUERY_MAX_CHARS,
  VECTOR_QUERY_MAX_TOP_K,
  VECTOR_TYPE_METADATA_KEY,
} from "@teak/shared/files/embeddings";
import { Data, Effect } from "effect";
import { errorMessage } from "../errors";
import { InvalidOpInput, OpFailure } from "../opFailure";
import type { FilesOpsEnv } from "../ops";
import { retrying } from "../retry";
import { VectorIndexes } from "../services/vectorIndexes";
import { AiCallFailed, aiCall, runAi } from "./aiEffect";
import type { WorkersAi } from "./workersAi";

/** Vectorize failed a read or write; the op answers INTERNAL with `cause`. */
export class VectorizeFailed extends Data.TaggedError("VectorizeFailed")<{
  readonly cause: unknown;
}> {}

/** What a vector op fails with. */
export type VectorError = OpFailure | AiCallFailed | VectorizeFailed;

/** One Vectorize call, failing with `VectorizeFailed`. */
const vectorize = <T>(
  call: () => Promise<T>
): Effect.Effect<T, VectorizeFailed> =>
  Effect.tryPromise({
    try: () => Promise.resolve().then(call),
    catch: (cause) => new VectorizeFailed({ cause }),
  });

// Vectorize answers a burst of writes with 429 (`VECTOR_UPSERT_ERROR (code =
// 40041): Too Many Requests`). It is load, not a fault: answer RATE_LIMITED
// so the backend backs off, instead of logging and reporting an internal error.
const VECTORIZE_RATE_LIMIT = /\b40041\b|too many requests/iu;

const isVectorizeRateLimit = (error: unknown) =>
  VECTORIZE_RATE_LIMIT.test(errorMessage(error));

// Vectorize also fails a write now and then with a 5xx of its own
// (`VECTOR_UPSERT_ERROR (code = 50139): Internal Server Error`). Upserts and
// deletes by id are idempotent, so those are retried briefly here; one that
// keeps failing is still reported, and the backend retries the card later.
const VECTORIZE_SERVER_ERROR = /\(code = 5\d{4}\)/u;
const VECTORIZE_WRITE_ATTEMPTS = 3;
const VECTORIZE_RETRY_DELAY_MS = 100;

const isVectorizeServerError = (error: unknown) =>
  VECTORIZE_SERVER_ERROR.test(errorMessage(error));

/**
 * A Vectorize write, retried briefly on its own 5xx. A 429 fails with the
 * `vector_rate_limited` OpFailure (RATE_LIMITED) and is never retried here.
 */
const vectorizeWrite = <T>(
  write: () => Promise<T>
): Effect.Effect<T, OpFailure | VectorizeFailed> =>
  retrying(write, {
    attempts: VECTORIZE_WRITE_ATTEMPTS,
    delayMs: (attempt) => VECTORIZE_RETRY_DELAY_MS * attempt,
    isRetryable: (error) =>
      !isVectorizeRateLimit(error) && isVectorizeServerError(error),
  }).pipe(
    Effect.mapError((cause) =>
      isVectorizeRateLimit(cause)
        ? new OpFailure("vector_rate_limited", { cause })
        : new VectorizeFailed({ cause })
    )
  );

const MAX_ITEM_TEXT_CHARS = 20_000;

const byteLength = (value: string) =>
  new TextEncoder().encode(value).byteLength;

const isBoundedString = (value: unknown, maxBytes: number): value is string =>
  typeof value === "string" &&
  value.length > 0 &&
  byteLength(value) <= maxBytes;

const parseShard = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new InvalidOpInput("invalid_vector_shard");
  }
  return value;
};

const parseNamespace = (value: unknown): string => {
  if (!isBoundedString(value, VECTOR_NAMESPACE_MAX_BYTES)) {
    throw new InvalidOpInput("invalid_vector_namespace");
  }
  return value;
};

const parseIds = (value: unknown, max: number): string[] => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > max ||
    !value.every((id) => isBoundedString(id, VECTOR_ID_MAX_BYTES))
  ) {
    throw new InvalidOpInput("invalid_vector_ids");
  }
  return Array.from(new Set(value as string[]));
};

export const parseEmbedUpsertParams = (
  params: Record<string, unknown>
): FilesEmbedUpsertParams => {
  const { items } = params;
  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    items.length > EMBED_UPSERT_MAX_ITEMS
  ) {
    throw new InvalidOpInput("invalid_embed_items");
  }
  const parsed = items.map((item) => {
    const { id, text, type } = (item ?? {}) as Record<string, unknown>;
    if (
      !isBoundedString(id, VECTOR_ID_MAX_BYTES) ||
      typeof text !== "string" ||
      !text.trim() ||
      text.length > MAX_ITEM_TEXT_CHARS ||
      !(type === undefined || isVectorCardType(type))
    ) {
      throw new InvalidOpInput("invalid_embed_items");
    }
    return type === undefined ? { id, text } : { id, text, type };
  });
  if (new Set(parsed.map((item) => item.id)).size !== parsed.length) {
    throw new InvalidOpInput("invalid_embed_items");
  }
  return {
    items: parsed,
    namespace: parseNamespace(params.namespace),
    shard: parseShard(params.shard),
  };
};

export const parseVectorIdsParams = (
  params: Record<string, unknown>,
  max: number
): { ids: string[]; shard: number } => ({
  ids: parseIds(params.ids, max),
  shard: parseShard(params.shard),
});

export const parseVectorQueryParams = (
  params: Record<string, unknown>
): FilesVectorQueryParams => {
  const { text, topK, type } = params;
  if (
    typeof text !== "string" ||
    !text.trim() ||
    text.length > VECTOR_QUERY_MAX_CHARS ||
    !(type === undefined || isVectorCardType(type))
  ) {
    throw new InvalidOpInput("invalid_vector_query");
  }
  if (
    typeof topK !== "number" ||
    !Number.isInteger(topK) ||
    topK < 1 ||
    topK > VECTOR_QUERY_MAX_TOP_K
  ) {
    throw new InvalidOpInput("invalid_vector_query");
  }
  return {
    namespace: parseNamespace(params.namespace),
    shard: parseShard(params.shard),
    text,
    topK,
    ...(type === undefined ? {} : { type }),
  };
};

const parseTopK = (value: unknown): number => {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > VECTOR_QUERY_MAX_TOP_K
  ) {
    throw new InvalidOpInput("invalid_vector_query");
  }
  return value;
};

export const parseVectorSimilarParams = (
  params: Record<string, unknown>
): FilesVectorSimilarParams => {
  if (!isBoundedString(params.id, VECTOR_ID_MAX_BYTES)) {
    throw new InvalidOpInput("invalid_vector_ids");
  }
  return {
    id: params.id,
    namespace: parseNamespace(params.namespace),
    shard: parseShard(params.shard),
    topK: parseTopK(params.topK),
  };
};

const indexForShard = (
  _env: FilesOpsEnv,
  shard: number
): Effect.Effect<Vectorize, OpFailure, VectorIndexes> =>
  VectorIndexes.use((indexes) => {
    const index = indexes.forShard(shard);
    return index
      ? Effect.succeed(index)
      : Effect.fail(new InvalidOpInput("invalid_vector_shard"));
  });

/** `effect` with the request's vector indexes (`VectorIndexes`). */
const withVectorIndexes = <A, E, R>(
  env: FilesOpsEnv,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, Exclude<R, VectorIndexes>> =>
  Effect.provide(effect, VectorIndexes.layer(env));

const embed = (
  env: FilesOpsEnv,
  texts: string[]
): Effect.Effect<number[][], OpFailure | AiCallFailed, WorkersAi> =>
  Effect.gen(function* () {
    if (!env.AI) {
      return yield* new AiCallFailed({ cause: new Error("ai_unavailable") });
    }
    const response = yield* aiCall({
      capacityRetries: 0,
      functionId: "teak.ai.embedding",
      input: { input: texts },
      model: CARD_EMBEDDING_MODEL,
    });
    const data = (response as { data?: unknown } | null)?.data;
    const vectors = Array.isArray(data)
      ? data.map((item) => (item as { embedding?: unknown } | null)?.embedding)
      : [];
    if (
      vectors.length !== texts.length ||
      !vectors.every(
        (vector) =>
          Array.isArray(vector) &&
          vector.length === CARD_EMBEDDING_DIMENSIONS &&
          vector.every((value) => typeof value === "number")
      )
    ) {
      return yield* new AiCallFailed({
        cause: new Error("embedding_output_invalid"),
      });
    }
    return vectors as number[][];
  });

export const embedUpsertEffect = (
  env: FilesOpsEnv,
  { items, namespace, shard }: FilesEmbedUpsertParams
): Effect.Effect<
  FilesEmbedUpsertResult,
  VectorError,
  VectorIndexes | WorkersAi
> =>
  Effect.gen(function* () {
    const index = yield* indexForShard(env, shard);
    const vectors = yield* embed(
      env,
      items.map((item) => cardEmbeddingDocument(item.text))
    );
    const mutation = yield* vectorizeWrite(() =>
      index.upsert(
        items.map((item, i) => ({
          id: item.id,
          namespace,
          values: vectors[i] as number[],
          ...(item.type
            ? { metadata: { [VECTOR_TYPE_METADATA_KEY]: item.type } }
            : {}),
        }))
      )
    );
    return { mutationId: mutation.mutationId, upserted: items.length };
  });

export const embedUpsert = (
  env: FilesOpsEnv,
  params: FilesEmbedUpsertParams
): Promise<FilesEmbedUpsertResult> =>
  runAi(env, withVectorIndexes(env, embedUpsertEffect(env, params)));

export const vectorDeleteEffect = (
  env: FilesOpsEnv,
  { ids, shard }: FilesVectorDeleteParams
): Effect.Effect<
  FilesVectorDeleteResult,
  OpFailure | VectorizeFailed,
  VectorIndexes
> =>
  Effect.gen(function* () {
    const index = yield* indexForShard(env, shard);
    const mutation = yield* vectorizeWrite(() => index.deleteByIds(ids));
    return { mutationId: mutation.mutationId };
  });

export const vectorDelete = (
  env: FilesOpsEnv,
  params: FilesVectorDeleteParams
): Promise<FilesVectorDeleteResult> =>
  runAi(env, withVectorIndexes(env, vectorDeleteEffect(env, params)));

export const vectorSimilarEffect = (
  env: FilesOpsEnv,
  { id, namespace, shard, topK }: FilesVectorSimilarParams
): Effect.Effect<
  FilesVectorSimilarResult,
  OpFailure | VectorizeFailed,
  VectorIndexes
> =>
  Effect.gen(function* () {
    const index = yield* indexForShard(env, shard);
    const [stored] = yield* vectorize(() => index.getByIds([id]));
    const values = stored?.values ? Array.from(stored.values) : [];
    if (stored?.namespace !== namespace || values.length === 0) {
      return { found: false, matches: [] };
    }
    const result = yield* vectorize(() =>
      index.query(values, {
        namespace,
        returnMetadata: "none",
        returnValues: false,
        topK: Math.min(topK + 1, VECTOR_QUERY_MAX_TOP_K),
      })
    );
    return {
      found: true,
      matches: result.matches
        .filter((match) => match.id !== id)
        .slice(0, topK)
        .map((match) => ({ id: match.id, score: match.score })),
    };
  });

export const vectorSimilar = (
  env: FilesOpsEnv,
  params: FilesVectorSimilarParams
): Promise<FilesVectorSimilarResult> =>
  runAi(env, withVectorIndexes(env, vectorSimilarEffect(env, params)));

const toMatches = (matches: VectorizeMatch[]) =>
  matches.map((match) => ({ id: match.id, score: match.score }));

/**
 * The cards closest to a search query. With `type`, only cards of that type,
 * so notes and links can't crowd a few images out of the top matches.
 * Vectors written before they carried a type never match the filter, so an
 * unfiltered query runs beside it and adds the untyped ones among its
 * matches; once every vector carries a type it adds nothing. An index without
 * the `type` metadata index may reject the filter, and none of its matches
 * read as typed: then the search runs as it did before types. A filter that
 * fails where vectors do carry types is a real failure.
 */
export const vectorQueryEffect = (
  env: FilesOpsEnv,
  { namespace, shard, text, topK, type }: FilesVectorQueryParams
): Effect.Effect<
  FilesVectorQueryResult,
  VectorError,
  VectorIndexes | WorkersAi
> =>
  Effect.gen(function* () {
    const index = yield* indexForShard(env, shard);
    const [vector] = yield* embed(env, [cardEmbeddingQuery(text)]);
    const options = {
      namespace,
      // The typings accept a boolean, but the production API rejects one
      // ("returnMetadata: expected value", code 40026). "all" would also cap
      // topK at 50; "none" and "indexed" allow 100.
      returnMetadata: "none",
      returnValues: false,
      topK,
    } satisfies VectorizeQueryOptions;
    if (!type) {
      const result = yield* vectorize(() =>
        index.query(vector as number[], options)
      );
      return { matches: toMatches(result.matches) };
    }
    const [typed, all] = yield* vectorize(() =>
      Promise.all([
        index
          .query(vector as number[], {
            ...options,
            filter: { [VECTOR_TYPE_METADATA_KEY]: type },
          })
          .then(
            (result) => result.matches,
            (error: unknown) => ({ error })
          ),
        index.query(vector as number[], {
          ...options,
          returnMetadata: "indexed",
        }),
      ])
    );
    const untyped = all.matches.filter(
      (match) => match.metadata?.[VECTOR_TYPE_METADATA_KEY] === undefined
    );
    let typedMatches: VectorizeMatch[] = [];
    if (Array.isArray(typed)) {
      typedMatches = typed;
    } else {
      if (untyped.length < all.matches.length) {
        return yield* new VectorizeFailed({ cause: typed.error });
      }
      yield* Effect.logWarning("[core-worker] vector type filter failed", {
        message:
          typed.error instanceof Error ? typed.error.message.slice(0, 200) : "",
        shard,
      });
    }
    const typedIds = new Set(typedMatches.map((match) => match.id));
    return {
      matches: toMatches(
        [...typedMatches, ...untyped.filter((match) => !typedIds.has(match.id))]
          .sort((left, right) => right.score - left.score)
          .slice(0, topK)
      ),
    };
  });

export const vectorQuery = (
  env: FilesOpsEnv,
  params: FilesVectorQueryParams
): Promise<FilesVectorQueryResult> =>
  runAi(env, withVectorIndexes(env, vectorQueryEffect(env, params)));
