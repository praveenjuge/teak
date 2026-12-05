import type { Doc } from "@teak/convex/_generated/dataModel";
import {
  buildRelevanceCardText,
  currentRelevanceScores,
  RELEVANCE_CANDIDATE_LIMIT,
  type RelevanceScore,
  relevanceSearchKey,
} from "@teak/convex/shared/search/relevance";
import {
  SEMANTIC_TOP_K,
  type SemanticRequest,
} from "@teak/convex/shared/search/semantic";
import {
  CARD_EMBEDDING_VERSION,
  CURRENT_VECTOR_SHARD,
  type FilesEnvelope,
  parseFilesKeyPrefix,
  readFilesOpOutcome,
  readRelevanceResult,
  sha256Hex,
  signFilesOpRequest,
  vectorNamespaceForUser,
} from "@teak/files-protocol";
import { asc, eq } from "drizzle-orm";
import { cards, semanticSearchResults } from "../../vault/schema";
import type { CardDoc } from "../cards/finish";
import type { ReadContext, ReadEnv } from "../context";
import { documentFrom } from "../documents";
import { readRelevanceScores, type SemanticRanking } from "../search/caches";

// Search by meaning and best-match scores, as `search/semanticActions.ts`
// and `search/relevanceActions.ts` get them on Convex: a signed op on the
// Core Worker (Vectorize, or Workers AI for relevance), reached over the
// `CORE` service binding. Each answer reads the cache Convex keeps in the
// account (`semanticSearchResults`, `searchRelevanceResults`) first. A read
// never writes, so teak-api doesn't add to those caches, and it doesn't
// spend Convex's `semanticSearch` rate limit either: both move with the
// writes.

/** How long the API waits on the Core Worker (`API_SEARCH_TIMEOUT_MS`). */
const API_SEARCH_TIMEOUT_MS = 1500;

/** Deployment values only these reads take, named as Convex names them. */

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
  return card?.userId === ctx.teakUserId && card.isDeleted !== true;
};

const isCoreConfigured = (env: ReadEnv) =>
  Boolean(env.CORE && env.FILES_BASE && env.FILES_SIGNING_SECRET);

/**
 * What an app action adds to a search (`requestSemanticResults`,
 * `requestRelevanceScores`): it spends the caller's `semanticSearch` token
 * and stores what the Core Worker found, as Convex's actions do. Reads leave
 * both alone.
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

/** Runs one op on the Core Worker; a decline or failure throws. */
const callCore = async <T>(
  env: ReadEnv,
  op: string,
  params: Record<string, unknown>,
  timeoutMs = API_SEARCH_TIMEOUT_MS
): Promise<T> => {
  const { CORE, FILES_BASE, FILES_SIGNING_SECRET } = env;
  if (!(CORE && FILES_BASE && FILES_SIGNING_SECRET)) {
    throw new Error("files_worker_not_configured");
  }
  const signed = await signFilesOpRequest({
    base: FILES_BASE,
    op,
    params,
    secret: FILES_SIGNING_SECRET,
  });
  const response = await CORE.fetch(signed.url, {
    body: signed.body,
    headers: signed.headers,
    method: signed.method,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const envelope = (await response
    .json()
    .catch(() => null)) as FilesEnvelope<T> | null;
  const outcome = readFilesOpOutcome(envelope, response.status);
  if (outcome.kind !== "ok") {
    throw new Error(`${op}_${outcome.code}`);
  }
  return outcome.data;
};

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

const askVectorService = async (
  env: ReadEnv,
  request: SemanticRequest,
  vectors: { namespace: string; shard: number },
  timeoutMs: number
): Promise<{ found: boolean; matches: { id: string; score: number }[] }> => {
  if (request.kind === "like") {
    return await callCore(
      env,
      "vector-similar",
      { ...vectors, id: request.cardId, topK: SEMANTIC_TOP_K },
      timeoutMs
    );
  }
  const result = await callCore<{ matches: { id: string; score: number }[] }>(
    env,
    "vector-query",
    {
      ...vectors,
      text: request.text,
      topK: SEMANTIC_TOP_K,
      ...(request.kind === "mood" ? { type: "image" } : {}),
    },
    timeoutMs
  );
  return { found: true, matches: result.matches };
};

/** `fetchSemanticRanking`: the meaning ranking for a search, and how it went. */
export const fetchSemanticRanking = async (
  ctx: Pick<ReadContext, "env" | "now" | "teakUserId" | "vault">,
  request: SemanticRequest | null,
  {
    cache,
    timeoutMs = API_SEARCH_TIMEOUT_MS,
  }: { cache?: SearchCacheWriter; timeoutMs?: number } = {}
): Promise<{
  outcome: SemanticOutcome;
  ranking: SemanticRanking | null;
  spentToken?: true;
}> => {
  const userId = ctx.teakUserId ?? "";
  if (!request) {
    return { outcome: "skipped", ranking: null };
  }
  if (
    request.kind === "like" &&
    !isSimilarAnchorAvailable(ctx, request.cardId)
  ) {
    return { outcome: "anchor_unavailable", ranking: null };
  }
  const namespace = vectorNamespaceForUser(
    `${parseFilesKeyPrefix(ctx.env.R2_KEY_PREFIX)}${userId}`
  );
  if (!(namespace && isCoreConfigured(ctx.env))) {
    return { outcome: "unavailable", ranking: null };
  }
  const key = await sha256Hex(
    `${CARD_EMBEDDING_VERSION}\n${request.cacheText}`
  );
  const cached = cachedRanking(ctx, key);
  if (cached && cached.expiresAt > ctx.now) {
    return cached.status === "pending"
      ? { outcome: "pending", ranking: null }
      : { outcome: "ok", ranking: cached.ranking };
  }
  if (cache && !(await cache.spend())) {
    console.warn("[search/semantic] rate_limited", { userId });
    return { outcome: "rate_limited", ranking: null };
  }
  try {
    const { found, matches } = await askVectorService(
      ctx.env,
      request,
      { namespace, shard: CURRENT_VECTOR_SHARD },
      timeoutMs
    );
    if (cache) {
      // No matches means the user has no vectors yet; caching that would
      // hide their first embedded cards until the entry expires.
      if (found && matches.length === 0) {
        return { outcome: "ok", ranking: [], spentToken: true };
      }
      const ranking = await cache.storeRanking(key, matches, !found);
      return found
        ? { outcome: "ok", ranking, spentToken: true }
        : { outcome: "pending", ranking: null, spentToken: true };
    }
    if (!found) {
      return { outcome: "pending", ranking: null, spentToken: true };
    }
    const ranking = matches
      .slice(0, SEMANTIC_TOP_K)
      .filter((match) => Number.isFinite(match.score))
      .map((match) => ({ cardId: match.id, score: match.score }));
    return { outcome: "ok", ranking, spentToken: true };
  } catch (error) {
    console.warn("[search/semantic] unavailable", {
      kind: request.kind,
      error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
    return { outcome: "unavailable", ranking: null, spentToken: true };
  }
};

/**
 * `ensureRelevanceScores`: best-match scores for a search's candidates,
 * from the cache, with the ones it lacks scored by the Core Worker.
 */
export const ensureRelevanceScores = async (
  ctx: Pick<ReadContext, "env" | "shadow" | "teakUserId" | "vault">,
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
): Promise<{
  outcome: "ok" | "skipped" | "unavailable" | "rate_limited";
  scores: RelevanceScore[] | null;
}> => {
  const { env } = ctx;
  const list = candidates.slice(0, RELEVANCE_CANDIDATE_LIMIT);
  if (!(text && list.length)) {
    return { outcome: "skipped", scores: null };
  }
  if (!isCoreConfigured(env)) {
    return { outcome: "unavailable", scores: null };
  }
  if (env.AI_PAUSED?.trim().toLowerCase() === "true") {
    return { outcome: "skipped", scores: null };
  }
  const userId = ctx.teakUserId ?? "";
  const cached = await readRelevanceScores(ctx, userId, text);
  const current = currentRelevanceScores(cached, list);
  const missing = list.filter((card) => !current.has(card._id));
  if (missing.length === 0) {
    return { outcome: "ok", scores: cached };
  }
  if (cache && !spentToken && !(await cache.spend())) {
    console.warn("[search/relevance] rate_limited", { userId });
    return { outcome: "rate_limited", scores: cached };
  }
  let scored: { id: string; score: number }[] | null = null;
  try {
    const data = await callCore<unknown>(
      env,
      "score-relevance",
      {
        // A shadow read's usage was Convex's to count.
        ...(ctx.shadow
          ? {}
          : { aiUsage: { convexSiteUrl: "teak-api", userId } }),
        query: text,
        cards: missing.map((card) => ({
          id: card._id,
          text: buildRelevanceCardText(card),
        })),
      },
      timeoutMs
    );
    scored =
      readRelevanceResult(
        data,
        missing.map((card) => card._id)
      )?.scores ?? null;
  } catch (error) {
    console.warn("[search/relevance] unavailable", {
      error: error instanceof Error ? error.message.slice(0, 200) : "unknown",
    });
  }
  if (!scored) {
    return { outcome: "unavailable", scores: cached };
  }
  const updatedAt = new Map(missing.map((card) => [card._id, card.updatedAt]));
  const fresh = scored.map(({ id, score }) => ({
    cardId: id as CardDoc["_id"],
    score,
    cardUpdatedAt: updatedAt.get(id as CardDoc["_id"]) ?? 0,
  }));
  if (
    cache &&
    !(await cache.storeScores(await relevanceSearchKey(text), fresh))
  ) {
    return { outcome: "unavailable", scores: cached };
  }
  const freshIds = new Set<string>(fresh.map((entry) => entry.cardId));
  return {
    outcome: "ok",
    scores: [
      ...fresh,
      ...(cached ?? []).filter((entry) => !freshIds.has(entry.cardId)),
    ],
  };
};
