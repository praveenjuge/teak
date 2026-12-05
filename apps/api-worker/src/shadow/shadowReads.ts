import {
  APP_API_FUNCTIONS,
  APP_API_PATH_PREFIX,
  type AppApiFunctionName,
  appApiFunctionFor,
} from "@teak/convex/shared/appApiContract";
import { matchPublicApiOperation } from "@teak/convex/shared/publicApiContract";
import type { Env } from "../env";
import { accountBackend } from "../router/accounts";
import { type Comparison, compareAnswers, type Json } from "./compare";
import { SHADOW_MAX_COPY_AGE_MS } from "./freshness";

// Shadow reads, teak-api's side. The edge proxy (apps/core-worker,
// src/edge/shadowReads.ts) hands over each read of a shadowed account with
// Convex's answer; teak-api runs the same request on its own routes and
// stores how the answers compare in D1 `shadow_reads`. The vault holds
// Convex as of its latest copy, so a difference while the account had
// written since that copy started, or while a copy ran, is `stale`, not a
// fault (`src/shadow/freshness.ts` keeps the copy recent).

/** What the edge sends for one read (core-worker's `ShadowReadInput`). */
export interface ShadowReadInput {
  at: number;
  authorization: string | null;
  body: string | null;
  /** Convex's answer; `body` is null when it was too large to hand over. */
  convex: { body: string | null; status: number };
  method: string;
  path: string;
  search: string;
  teakUserId: string;
}

export type ShadowOutcome = "differs" | "error" | "match" | "skipped" | "stale";

/** What one shadowed read found, as recorded. */
export interface ShadowResult {
  comparison?: Comparison;
  outcome: ShadowOutcome;
  reason?: string;
  route: string;
}

/** Runs a request on teak-api's own routes, as the shadowed account. */
export type RunRead = (
  request: Request,
  teakUserId: string
) => Promise<Response>;

/** App functions whose answer is a ranked list: compared as a set. */
const RANKED_APP_READS = new Set<AppApiFunctionName>([
  "cards:searchCardLinkSuggestions",
  "cards:searchCards",
  "cards:searchCardsPaginated",
  "cards:searchMobileCardSummariesPaginated",
]);

interface ReadRoute {
  /** Convex answers a read with a cursor it wrote; teak-api can't read it. */
  convexCursor: boolean;
  name: string;
  ranked: boolean;
}

const parseJson = (text: string | null): unknown => {
  if (!text?.trim()) {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const hasCursor = (value: unknown): boolean => {
  if (!value || typeof value !== "object") {
    return false;
  }
  const paginationOpts = (
    value as { paginationOpts?: { cursor?: unknown; endCursor?: unknown } }
  ).paginationOpts;
  return (
    typeof paginationOpts?.cursor === "string" ||
    typeof paginationOpts?.endCursor === "string"
  );
};

/** The read a request is, or null when it isn't one teak-api shadows. */
export const readRoute = (input: ShadowReadInput): ReadRoute | null => {
  if (input.path.startsWith(APP_API_PATH_PREFIX)) {
    const fn = appApiFunctionFor(input.path);
    // Only queries: a mutation or action may write, and teak-api answers
    // writes 501 until phase 11.
    return fn &&
      input.method === "POST" &&
      APP_API_FUNCTIONS[fn.name] === "query"
      ? {
          convexCursor: hasCursor(parseJson(input.body)),
          name: fn.name,
          ranked: RANKED_APP_READS.has(fn.name),
        }
      : null;
  }
  const match =
    input.method === "GET"
      ? matchPublicApiOperation(input.method, input.path)
      : null;
  if (!match) {
    return null;
  }
  const query = new URLSearchParams(input.search);
  return {
    convexCursor: Boolean(query.get("cursor")),
    name: match.operationId,
    ranked:
      match.operationId === "listCards" &&
      Boolean(query.get("q") || query.get("similarTo")),
  };
};

export interface AccountState {
  copyFinishedAt: number | null;
  /** Whether the latest copy ended with every table equal. */
  copyOk: boolean;
  copyStartedAt: number | null;
  lastWriteAt: number | null;
}

/**
 * Whether the vault may hold an older account than Convex answered from: no
 * copy yet, a copy running, one that failed or ended with tables unequal,
 * a write since it started, or a copy older than the daily refresh keeps
 * it (what changes without a request through the edge, such as save by
 * email, isn't noted as a write).
 */
export const isCopyBehind = (state: AccountState, at: number): boolean => {
  if (state.copyStartedAt === null) {
    return true;
  }
  if (state.copyFinishedAt !== null && !state.copyOk) {
    return true;
  }
  const copying =
    state.copyFinishedAt === null || state.copyFinishedAt < state.copyStartedAt;
  const wroteSince =
    state.lastWriteAt !== null && state.lastWriteAt >= state.copyStartedAt;
  return (
    copying ||
    wroteSince ||
    at < state.copyStartedAt ||
    at - state.copyStartedAt >= SHADOW_MAX_COPY_AGE_MS
  );
};

export const readAccountState = async (
  db: D1Database,
  teakUserId: string
): Promise<AccountState> => {
  const row = await db
    .prepare(
      "SELECT last_write_at, copy_started_at, copy_finished_at, copy_ok FROM shadow_accounts WHERE teak_user_id = ?"
    )
    .bind(teakUserId)
    .first<{
      copy_finished_at: number | null;
      copy_ok: number | null;
      copy_started_at: number | null;
      last_write_at: number | null;
    }>();
  return {
    copyFinishedAt: row?.copy_finished_at ?? null,
    copyOk: row?.copy_ok === 1,
    copyStartedAt: row?.copy_started_at ?? null,
    lastWriteAt: row?.last_write_at ?? null,
  };
};

/** Records a write of the account: its copy is behind from `at` on. */
export const noteShadowWrite = async (
  db: D1Database,
  { at, teakUserId }: { at: number; teakUserId: string }
) => {
  await db
    .prepare(
      "INSERT INTO shadow_accounts (teak_user_id, last_write_at) VALUES (?, ?) ON CONFLICT (teak_user_id) DO UPDATE SET last_write_at = max(coalesce(last_write_at, 0), excluded.last_write_at)"
    )
    .bind(teakUserId, at)
    .run();
};

interface Recorded {
  comparison?: Comparison;
  outcome: ShadowOutcome;
  reason?: string;
  teakApiMs?: number;
  teakApiStatus?: number;
}

const record = async (
  db: D1Database,
  input: ShadowReadInput,
  route: string,
  state: AccountState,
  result: Recorded
) => {
  await db
    .prepare(
      "INSERT INTO shadow_reads (at, teak_user_id, route, method, path, outcome, reason, convex_status, teak_api_status, teak_api_ms, differences, copy_started_at, last_write_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .bind(
      input.at,
      input.teakUserId,
      route,
      input.method,
      `${input.path}${input.search}`.slice(0, 2000),
      result.outcome,
      result.reason ?? null,
      input.convex.status,
      result.teakApiStatus ?? null,
      result.teakApiMs ?? null,
      result.comparison && !result.comparison.match
        ? JSON.stringify({
            items: result.comparison.differences,
            truncated: result.comparison.truncated,
          })
        : null,
      state.copyStartedAt,
      state.lastWriteAt
    )
    .run();
  if (result.outcome !== "match") {
    console.log("[shadow]", {
      route,
      outcome: result.outcome,
      reason: result.reason,
      differences: result.comparison?.differences.length,
    });
  }
};

const ensureAccount = async (db: D1Database, teakUserId: string) => {
  await db
    .prepare(
      "INSERT INTO shadow_accounts (teak_user_id) VALUES (?) ON CONFLICT (teak_user_id) DO NOTHING"
    )
    .bind(teakUserId)
    .run();
};

/** Runs one shadowed read and records how it compares. */
export const runShadowRead = async (
  env: Pick<Env, "CONVEX_SITE_URL" | "GLOBAL_DB">,
  runRead: RunRead,
  input: ShadowReadInput
): Promise<ShadowResult | null> => {
  const route = readRoute(input);
  if (!route) {
    return null;
  }
  const db = env.GLOBAL_DB;
  // Only an account Convex serves: once one moves, there is no Convex
  // answer worth comparing, and its vault is no copy.
  const backend = await accountBackend(db, input.teakUserId);
  if (backend !== null && backend !== "convex") {
    return {
      outcome: "skipped",
      reason: "the account isn't on Convex",
      route: route.name,
    };
  }
  await ensureAccount(db, input.teakUserId);
  const state = await readAccountState(db, input.teakUserId);
  const skip = async (reason: string): Promise<ShadowResult> => {
    await record(db, input, route.name, state, { outcome: "skipped", reason });
    return { outcome: "skipped", reason, route: route.name };
  };
  if (state.copyStartedAt === null) {
    return await skip("the account has no copy yet");
  }
  if (route.convexCursor) {
    return await skip("Convex's cursor");
  }
  if (input.convex.status === 429) {
    // A shadow read spends no limit on teak-api, so it would answer.
    return await skip("Convex rate-limited the read");
  }
  if (input.convex.body === null) {
    return await skip("Convex's answer is too large to compare");
  }
  const convexBody = parseJson(input.convex.body);
  if (convexBody === undefined) {
    return await skip("Convex's answer isn't JSON");
  }

  const headers = new Headers();
  if (input.authorization) {
    headers.set("Authorization", input.authorization);
  }
  if (input.body !== null) {
    headers.set("Content-Type", "application/json");
  }
  // On the origin Convex answered from: answers build links from it.
  const origin = env.CONVEX_SITE_URL
    ? new URL(env.CONVEX_SITE_URL).origin
    : "https://teak-api.shadow";
  const request = new Request(`${origin}${input.path}${input.search}`, {
    method: input.method,
    headers,
    body: input.body,
  });
  const started = Date.now();
  let teakApi: { body: unknown; status: number };
  try {
    const response = await runRead(request, input.teakUserId);
    const text = await response.text();
    teakApi = { status: response.status, body: parseJson(text) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    await record(db, input, route.name, state, {
      outcome: "error",
      reason,
      teakApiMs: Date.now() - started,
    });
    return { outcome: "error", reason, route: route.name };
  }
  const teakApiMs = Date.now() - started;
  if (teakApi.status === 401 && input.path.startsWith(APP_API_PATH_PREFIX)) {
    // teak-api refused the session token: the edge picked the account from
    // a token it can't verify, and Convex answers a token it can't verify
    // as signed out, so a forged token would compare too. Nothing of the
    // account's is compared and nothing is recorded; it is only logged.
    console.warn("[shadow] teak-api refused the token", { route: route.name });
    return {
      outcome: "skipped",
      reason: "teak-api refused the token",
      route: route.name,
    };
  }
  const comparison = compareAnswers(
    { status: input.convex.status, body: convexBody as Json },
    {
      status: teakApi.status,
      body: (teakApi.body === undefined ? null : teakApi.body) as Json,
    },
    { ranked: route.ranked }
  );
  let outcome: ShadowOutcome = "match";
  let recordedState = state;
  if (!comparison.match) {
    // The edge notes a write only after Convex answers it, so a write that
    // raced this read may land after the state read above: read it again.
    // Either state behind makes it stale: a copy running at the first read
    // may have ended by the second, after the replay read part of it.
    recordedState = await readAccountState(db, input.teakUserId);
    outcome =
      isCopyBehind(state, input.at) || isCopyBehind(recordedState, input.at)
        ? "stale"
        : "differs";
  }
  await record(db, input, route.name, recordedState, {
    comparison,
    outcome,
    teakApiMs,
    teakApiStatus: teakApi.status,
  });
  return { comparison, outcome, route: route.name };
};

export interface ShadowSummary {
  accounts: Record<string, unknown>[];
  byRoute: { count: number; outcome: string; route: string }[];
  latest: Record<string, unknown>[];
  outcomes: Record<string, number>;
  since: number;
}

/**
 * What the shadow found since `since`: how many reads came out each way,
 * per route, the latest reads that didn't match, and each account's copy.
 * The gate reads it: no unexplained `differs`.
 */
export const shadowSummary = async (
  db: D1Database,
  since: number
): Promise<ShadowSummary> => {
  const [byRoute, latest, accounts] = await Promise.all([
    db
      .prepare(
        "SELECT route, outcome, count(*) AS count FROM shadow_reads WHERE at >= ? GROUP BY route, outcome ORDER BY route, outcome"
      )
      .bind(since)
      .all<{ count: number; outcome: string; route: string }>(),
    db
      .prepare(
        "SELECT at, route, method, path, outcome, reason, convex_status, teak_api_status, teak_api_ms, differences FROM shadow_reads WHERE at >= ? AND outcome IN ('differs', 'error') ORDER BY at DESC LIMIT 50"
      )
      .bind(since)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        "SELECT teak_user_id, last_write_at, copy_started_at, copy_finished_at, copy_ok, copy_error FROM shadow_accounts"
      )
      .all<Record<string, unknown>>(),
  ]);
  const outcomes: Record<string, number> = {};
  for (const row of byRoute.results) {
    outcomes[row.outcome] = (outcomes[row.outcome] ?? 0) + row.count;
  }
  return {
    since,
    outcomes,
    byRoute: byRoute.results,
    latest: latest.results.map((row) => ({
      ...row,
      differences:
        typeof row.differences === "string"
          ? JSON.parse(row.differences)
          : null,
    })),
    accounts: accounts.results,
  };
};
