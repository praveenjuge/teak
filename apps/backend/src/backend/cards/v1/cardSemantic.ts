import { readRelevanceResult } from "@teak/shared/files/decisions";
import {
  CARD_EMBEDDING_VERSION,
  CURRENT_VECTOR_SHARD,
  vectorNamespaceForUser,
} from "@teak/shared/files/embeddings";
import { parseFilesKeyPrefix } from "@teak/shared/files/storage";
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
import { Data, Effect } from "effect";
import { errorMessage } from "../../../errors";
import {
  readSecret,
  readSetting,
  readText,
  settings,
} from "../../../services/config";
import { sha256Hex } from "../../../services/crypto";
import type { GlobalDatabaseFailed } from "../../../services/globalDatabase";
import { causeMessage } from "../../background/causeMessage";
import { type CoreOps, coreOp } from "../../background/core";
import type { Doc } from "../../documents/model";
import type { ReadError } from "../../reads/appApi";
import type { ReadContext, ReadEnv } from "../../reads/context";
import {
  cachedRelevanceScores,
  type SemanticRanking,
} from "../../search/caches";
import { cards, semanticSearchResults } from "../../vault/schema";
import { vaultDocument } from "../../vault/vaultSql";
import type { CardDoc } from "../finish";

// Search by meaning and best-match scores from `CORE`, the account's cache
// first. A read never writes, so it doesn't add to those caches or spend the
// `semanticSearch` limit; the app's search actions do both
// (`SearchCacheWriter`).

// An index nobody asked for a while takes about 2 s to answer its first
// question. A search that gives up earlier finds words only, which is what
// someone who searches now and then would always get.
const API_SEARCH_TIMEOUT_MS = 3000;
// `like:` and `mood:` have no words to fall back on, so they wait as long as
// the web app does (`GRID_SEMANTIC_TIMEOUT_MS`).
const API_SIMILAR_TIMEOUT_MS = 5000;
const API_RELEVANCE_TIMEOUT_MS = 1500;

export type SemanticOutcome =
  | "ok"
  | "skipped"
  | "rate_limited"
  | "unavailable"
  | "pending"
  | "anchor_unavailable";

export const isSimilarAnchorAvailable = Effect.fnUntraced(function* (
  ctx: Pick<ReadContext, "teakUserId" | "vault">,
  cardId: string
): Effect.fn.Return<boolean> {
  const card = yield* vaultDocument<CardDoc>(
    ctx.vault,
    cards,
    ctx.vault.sql`WHERE id = ${cardId} LIMIT 1`
  );
  return card !== null && card.isDeleted !== true;
});

const isCoreConfigured = (env: ReadEnv) =>
  Boolean(
    env.CORE &&
    readText(env, settings.filesBase) &&
    readSecret(env, settings.filesSigningSecret)
  );

type SearchCacheFailed = GlobalDatabaseFailed | ReadError;

export interface SearchCacheWriter {
  spend: () => Effect.Effect<boolean, SearchCacheFailed>;
  storeRanking: (
    key: string,
    matches: { id: string; score: number }[],
    pending: boolean
  ) => Effect.Effect<SemanticRanking, SearchCacheFailed>;
  storeScores: (
    key: string,
    scores: { cardId: string; cardUpdatedAt: number; score: number }[]
  ) => Effect.Effect<boolean, SearchCacheFailed>;
}

export class CoreSearchFailed extends Data.TaggedError("CoreSearchFailed")<{
  message: string;
}> {}

const callCore = <Result>(
  env: ReadEnv,
  name: string,
  call: (core: CoreOps) => Promise<Result>,
  timeoutMs: number
): Effect.Effect<Result, CoreSearchFailed> =>
  coreOp(env, call, { timeoutMs }).pipe(
    Effect.mapError(
      ({ cause }) => new CoreSearchFailed({ message: errorMessage(cause) })
    ),
    Effect.flatMap((outcome) =>
      outcome.kind === "ok"
        ? Effect.succeed(outcome.data)
        : Effect.fail(
            new CoreSearchFailed({ message: `${name}_${outcome.code}` })
          )
    )
  );

const cachedRanking = (ctx: Pick<ReadContext, "vault">, key: string) =>
  vaultDocument<Doc<"semanticSearchResults">>(
    ctx.vault,
    semanticSearchResults,
    ctx.vault.sql`WHERE key = ${key} ORDER BY creation_time, id LIMIT 1`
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

export const semanticRanking = Effect.fn("semanticRanking")(function* (
  ctx: Pick<ReadContext, "env" | "now" | "teakUserId" | "vault">,
  request: SemanticRequest | null,
  {
    cache,
    timeoutMs = request?.kind === "text"
      ? API_SEARCH_TIMEOUT_MS
      : API_SIMILAR_TIMEOUT_MS,
  }: { cache?: SearchCacheWriter; timeoutMs?: number } = {}
) {
  const answer = (value: RankingAnswer) => value;
  const userId = ctx.teakUserId ?? "";
  if (!request) {
    return answer({ outcome: "skipped", ranking: null });
  }
  if (
    request.kind === "like" &&
    !(yield* isSimilarAnchorAvailable(ctx, request.cardId))
  ) {
    return answer({ outcome: "anchor_unavailable", ranking: null });
  }
  const namespace = vectorNamespaceForUser(
    `${parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX)}${userId}`
  );
  if (!(namespace && isCoreConfigured(ctx.env))) {
    return answer({ outcome: "unavailable", ranking: null });
  }
  const key = yield* sha256Hex(
    `${CARD_EMBEDDING_VERSION}\n${request.cacheText}`
  );
  const cached = yield* cachedRanking(ctx, key);
  if (cached && cached.expiresAt > ctx.now) {
    return cached.status === "pending"
      ? answer({ outcome: "pending", ranking: null })
      : answer({ outcome: "ok", ranking: cached.ranking });
  }
  if (cache && !(yield* cache.spend())) {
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
        return cache.storeRanking(key, matches, !found).pipe(
          Effect.catchCause((cause) =>
            Effect.fail(new CoreSearchFailed({ message: causeMessage(cause) }))
          ),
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

interface ScoresAnswer {
  outcome: "ok" | "skipped" | "unavailable" | "rate_limited";
  scores: RelevanceScore[] | null;
}

export const relevanceScores = Effect.fn("relevanceScores")(function* (
  ctx: Pick<ReadContext, "env" | "teakUserId" | "vault">,
  {
    cache,
    candidates,
    spentToken = false,
    text,
    timeoutMs = API_RELEVANCE_TIMEOUT_MS,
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
  const cached = yield* cachedRelevanceScores(ctx, text);
  const current = currentRelevanceScores(cached, list);
  const missing = list.filter((card) => !current.has(card.id));
  if (missing.length === 0) {
    return answer({ outcome: "ok", scores: cached });
  }
  if (cache && !spentToken && !(yield* cache.spend())) {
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
          id: card.id,
          text: buildRelevanceCardText(card),
        })),
      }),
    timeoutMs
  ).pipe(
    Effect.map(
      (data) =>
        readRelevanceResult(
          data,
          missing.map((card) => card.id)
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
  const updatedAt = new Map(missing.map((card) => [card.id, card.updatedAt]));
  const fresh = scored.map(({ id, score }) => ({
    cardId: id as CardDoc["id"],
    score,
    cardUpdatedAt: updatedAt.get(id as CardDoc["id"]) ?? 0,
  }));
  if (cache) {
    const searchKey = yield* Effect.promise(() => relevanceSearchKey(text));
    if (!(yield* cache.storeScores(searchKey, fresh))) {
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
