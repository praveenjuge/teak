import { readRelevanceResult } from "@teak/shared/files/decisions";
import {
  CARD_EMBEDDING_VERSION,
  CURRENT_VECTOR_SHARD,
  vectorNamespaceForUser,
} from "@teak/shared/files/embeddings";
import { sha256Hex } from "@teak/shared/files/hash";
import { parseFilesKeyPrefix } from "@teak/shared/files/storage";
import type { Doc } from "@teak/shared/model";
import {
  buildRelevanceCardText,
  currentRelevanceScores,
  RELEVANCE_CANDIDATE_LIMIT,
  type RelevanceScore,
  relevanceSearchKey,
} from "@teak/shared/search/relevance";
import {
  SEMANTIC_TOP_K,
  type SemanticRequest,
} from "@teak/shared/search/semantic";
import { asc, eq } from "drizzle-orm";
import { Data, Effect } from "effect";
import {
  readSecret,
  readSetting,
  readText,
  settings,
} from "../../../services/config";
import { type CoreOps, callCoreOp } from "../../background/core";
import type { ReadContext, ReadEnv } from "../../reads/context";
import { documentFrom } from "../../reads/documents";
import { readRelevanceScores, type SemanticRanking } from "../../search/caches";
import { cards, semanticSearchResults } from "../../vault/schema";
import type { CardDoc } from "../finish";

// Search by meaning and best-match scores: a signed op on the Core Worker
// (Vectorize, or Workers AI for relevance), reached over the `CORE` service
// binding. Each answer reads the account's cache (`semanticSearchResults`,
// `searchRelevanceResults`) first. A read never writes, so it doesn't add to
// those caches or spend the `semanticSearch` rate limit; the app's search
// actions do both (`SearchCacheWriter`).

/** How long the API waits on the Core Worker (`API_SEARCH_TIMEOUT_MS`). */
const API_SEARCH_TIMEOUT_MS = 1500;

export type SemanticOutcome =
  | "ok"
  | "skipped"
  | "rate_limited"
  | "unavailable"
  | "pending"
  | "anchor_unavailable";

/** A card `similarTo` can start from: the caller's, outside Trash. */
export const isSimilarAnchorAvailable = (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  cardId: string
): boolean => {
  const card = documentFrom<CardDoc>(
    cards,
    ctx.vault.select().from(cards).where(eq(cards.id, cardId)).limit(1).values()
  );
  return card !== null && card.isDeleted !== true;
};

const isCoreConfigured = (env: ReadEnv) =>
  Boolean(
    env.CORE &&
      readText(env, settings.filesBase) &&
      readSecret(env, settings.filesSigningSecret)
  );

/**
 * What an app action adds to a search (`requestSemanticResults`,
 * `requestRelevanceScores`): it spends the caller's `semanticSearch` token
 * and stores what the Core Worker found. Reads leave both alone.
 */
export interface SearchCacheWriter {
  /** Spends a `semanticSearch` token; false when none is left. */
  spend: () => Promise<boolean>;
  storeRanking: (
    key: string,
    matches: { id: string; score: number }[],
    pending: boolean
  ) => Promise<SemanticRanking>;
  /** False when the account is being deleted. */
  storeScores: (
    key: string,
    scores: { cardId: string; cardUpdatedAt: number; score: number }[]
  ) => Promise<boolean>;
}

/** A Core Worker search op declined, failed or threw; `message` says which. */
export class CoreSearchFailed extends Data.TaggedError("CoreSearchFailed")<{
  message: string;
}> {}

/** Runs one op on the Core Worker; a decline or failure fails. */
const callCore = <Result>(
  env: ReadEnv,
  name: string,
  call: (core: CoreOps) => Promise<Result>,
  timeoutMs = API_SEARCH_TIMEOUT_MS
): Effect.Effect<Result, CoreSearchFailed> =>
  Effect.tryPromise({
    try: () => callCoreOp(env, call, { timeoutMs }),
    catch: (error) =>
      new CoreSearchFailed({
        message: error instanceof Error ? error.message : String(error),
      }),
  }).pipe(
    Effect.flatMap((outcome) =>
      outcome.kind === "ok"
        ? Effect.succeed(outcome.data)
        : Effect.fail(
            new CoreSearchFailed({ message: `${name}_${outcome.code}` })
          )
    )
  );

/** A cached meaning ranking for a key (`getCachedRanking`), or null. */
const cachedRanking = (ctx: Pick<ReadContext, "vault">, key: string) =>
  documentFrom<Doc<"semanticSearchResults">>(
    semanticSearchResults,
    ctx.vault
      .select()
      .from(semanticSearchResults)
      .where(eq(semanticSearchResults.key, key))
      .orderBy(
        asc(semanticSearchResults.creationTime),
        asc(semanticSearchResults.id)
      )
      .limit(1)
      .values()
  );

const askVectorService = (
  env: ReadEnv,
  request: SemanticRequest,
  vectors: { namespace: string; shard: number },
  timeoutMs: number
): Effect.Effect<
  { found: boolean; matches: { id: string; score: number }[] },
  CoreSearchFailed
> =>
  request.kind === "like"
    ? callCore(
        env,
        "vector-similar",
        (core) =>
          core.vectorSimilar({
            ...vectors,
            id: request.cardId,
            topK: SEMANTIC_TOP_K,
          }),
        timeoutMs
      )
    : callCore(
        env,
        "vector-query",
        (core) =>
          core.vectorQuery({
            ...vectors,
            text: request.text,
            topK: SEMANTIC_TOP_K,
            ...(request.kind === "mood" ? { type: "image" } : {}),
          }),
        timeoutMs
      ).pipe(
        Effect.map((result) => ({ found: true, matches: result.matches }))
      );

interface RankingAnswer {
  outcome: SemanticOutcome;
  ranking: SemanticRanking | null;
  spentToken?: true;
}

/** `fetchSemanticRanking`: the meaning ranking for a search, and how it went. */
export const semanticRanking = Effect.fn("semanticRanking")(function* (
  ctx: Pick<ReadContext, "env" | "now" | "teakUserId" | "vault">,
  request: SemanticRequest | null,
  {
    cache,
    timeoutMs = API_SEARCH_TIMEOUT_MS,
  }: { cache?: SearchCacheWriter; timeoutMs?: number } = {}
) {
  const answer = (value: RankingAnswer) => value;
  const userId = ctx.teakUserId ?? "";
  if (!request) {
    return answer({ outcome: "skipped", ranking: null });
  }
  if (
    request.kind === "like" &&
    !isSimilarAnchorAvailable(ctx, request.cardId)
  ) {
    return answer({ outcome: "anchor_unavailable", ranking: null });
  }
  const namespace = vectorNamespaceForUser(
    `${parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX)}${userId}`
  );
  if (!(namespace && isCoreConfigured(ctx.env))) {
    return answer({ outcome: "unavailable", ranking: null });
  }
  const key = yield* Effect.promise(() =>
    sha256Hex(`${CARD_EMBEDDING_VERSION}\n${request.cacheText}`)
  );
  const cached = cachedRanking(ctx, key);
  if (cached && cached.expiresAt > ctx.now) {
    return cached.status === "pending"
      ? answer({ outcome: "pending", ranking: null })
      : answer({ outcome: "ok", ranking: cached.ranking });
  }
  if (cache && !(yield* Effect.promise(() => cache.spend()))) {
    yield* Effect.logWarning("[search/semantic] rate_limited", { userId });
    return answer({ outcome: "rate_limited", ranking: null });
  }
  return yield* askVectorService(
    ctx.env,
    request,
    { namespace, shard: CURRENT_VECTOR_SHARD },
    timeoutMs
  ).pipe(
    Effect.flatMap(({ found, matches }) => {
      if (cache) {
        // No matches means the user has no vectors yet; caching that would
        // hide their first embedded cards until the entry expires.
        if (found && matches.length === 0) {
          return Effect.succeed(
            answer({ outcome: "ok", ranking: [], spentToken: true })
          );
        }
        return Effect.tryPromise({
          try: () => cache.storeRanking(key, matches, !found),
          catch: (error) =>
            new CoreSearchFailed({
              message: error instanceof Error ? error.message : "unknown",
            }),
        }).pipe(
          Effect.map((ranking) =>
            found
              ? answer({ outcome: "ok", ranking, spentToken: true })
              : answer({ outcome: "pending", ranking: null, spentToken: true })
          )
        );
      }
      if (!found) {
        return Effect.succeed(
          answer({ outcome: "pending", ranking: null, spentToken: true })
        );
      }
      const ranking = matches
        .slice(0, SEMANTIC_TOP_K)
        .filter((match) => Number.isFinite(match.score))
        .map((match) => ({ cardId: match.id, score: match.score }));
      return Effect.succeed(
        answer({ outcome: "ok", ranking, spentToken: true })
      );
    }),
    Effect.catch((failed) =>
      Effect.as(
        Effect.logWarning("[search/semantic] unavailable", {
          kind: request.kind,
          error: failed.message.slice(0, 200),
        }),
        answer({ outcome: "unavailable", ranking: null, spentToken: true })
      )
    )
  );
});

/** `semanticRanking` as a Promise. */
export const fetchSemanticRanking = (
  ...args: Parameters<typeof semanticRanking>
): Promise<RankingAnswer> => Effect.runPromise(semanticRanking(...args));

interface ScoresAnswer {
  outcome: "ok" | "skipped" | "unavailable" | "rate_limited";
  scores: RelevanceScore[] | null;
}

/**
 * `ensureRelevanceScores`: best-match scores for a search's candidates,
 * from the cache, with the ones it lacks scored by the Core Worker.
 */
export const relevanceScores = Effect.fn("relevanceScores")(function* (
  ctx: Pick<ReadContext, "env" | "teakUserId" | "vault">,
  {
    cache,
    candidates,
    spentToken = false,
    text,
    timeoutMs = API_SEARCH_TIMEOUT_MS,
  }: {
    cache?: SearchCacheWriter;
    candidates: readonly CardDoc[];
    spentToken?: boolean;
    text: string;
    timeoutMs?: number;
  }
) {
  const answer = (value: ScoresAnswer) => value;
  const { env } = ctx;
  const list = candidates.slice(0, RELEVANCE_CANDIDATE_LIMIT);
  if (!(text && list.length)) {
    return answer({ outcome: "skipped", scores: null });
  }
  if (!isCoreConfigured(env)) {
    return answer({ outcome: "unavailable", scores: null });
  }
  if (readSetting(env, settings.aiPaused)) {
    return answer({ outcome: "skipped", scores: null });
  }
  const userId = ctx.teakUserId ?? "";
  const cached = yield* Effect.promise(() => readRelevanceScores(ctx, text));
  const current = currentRelevanceScores(cached, list);
  const missing = list.filter((card) => !current.has(card._id));
  if (missing.length === 0) {
    return answer({ outcome: "ok", scores: cached });
  }
  if (cache && !spentToken && !(yield* Effect.promise(() => cache.spend()))) {
    yield* Effect.logWarning("[search/relevance] rate_limited", { userId });
    return answer({ outcome: "rate_limited", scores: cached });
  }
  const scored = yield* callCore(
    env,
    "score-relevance",
    (core) =>
      core.scoreRelevance({
        aiUsage: { userId },
        query: text,
        cards: missing.map((card) => ({
          id: card._id,
          text: buildRelevanceCardText(card),
        })),
      }),
    timeoutMs
  ).pipe(
    Effect.map(
      (data) =>
        readRelevanceResult(
          data,
          missing.map((card) => card._id)
        )?.scores ?? null
    ),
    Effect.catch((failed) =>
      Effect.as(
        Effect.logWarning("[search/relevance] unavailable", {
          error: failed.message.slice(0, 200),
        }),
        null
      )
    )
  );
  if (!scored) {
    return answer({ outcome: "unavailable", scores: cached });
  }
  const updatedAt = new Map(missing.map((card) => [card._id, card.updatedAt]));
  const fresh = scored.map(({ id, score }) => ({
    cardId: id as CardDoc["_id"],
    score,
    cardUpdatedAt: updatedAt.get(id as CardDoc["_id"]) ?? 0,
  }));
  if (cache) {
    const searchKey = yield* Effect.promise(() => relevanceSearchKey(text));
    if (!(yield* Effect.promise(() => cache.storeScores(searchKey, fresh)))) {
      return answer({ outcome: "unavailable", scores: cached });
    }
  }
  const freshIds = new Set<string>(fresh.map((entry) => entry.cardId));
  return answer({
    outcome: "ok",
    scores: [
      ...fresh,
      ...(cached ?? []).filter((entry) => !freshIds.has(entry.cardId)),
    ],
  });
});

/** `relevanceScores` as a Promise. */
export const ensureRelevanceScores = (
  ...args: Parameters<typeof relevanceScores>
): Promise<ScoresAnswer> => Effect.runPromise(relevanceScores(...args));
