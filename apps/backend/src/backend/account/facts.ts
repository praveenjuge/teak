import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import { Effect, Option, Schema } from "effect";
import {
  asGlobalFailure,
  type GlobalDatabaseFailed,
} from "../../services/globalDatabase";
import type { GlobalDb, ReadEnv, VaultDb } from "../reads/context";
import { addMeta, readMeta, writeMeta } from "../vault/meta";
import { vaultRun } from "../vault/vaultSql";
import type { WriteAccount } from "../writes/context";
import { newDocumentId } from "../writes/store";
import {
  billingDisabled,
  isProAccount,
  readFreeCardAllowance,
} from "./profile";

// What a write must know about its account, kept in the vault so the write
// doesn't wait for D1: a live account's plan (`account_facts`) and that the
// account is being deleted (`account_deletion`). D1 stays the truth. Whatever
// changes it there tells the vault afterwards (`forgetAccountFacts`): Polar's
// webhook, account deletion and point-in-time recovery. The vault also reads
// D1 again every few hours, so a change it never heard of can't last.
//
// Only a live account's facts are kept: one that is closing or closed is read
// from D1 on every write, as is one D1 has no user for.

const FACTS_KEY = "account_facts";
/** The deletion's mark in the vault, which account deletion clears. */
export const DELETING_KEY = "account_deletion";

export const FACTS_TTL_MS = 6 * 60 * 60 * 1000;
/** How long "free" stands once the card limit would refuse a save. */
export const AT_LIMIT_TTL_MS = 60 * 1000;
/** How long a write that has facts to fall back on waits for D1. */
const RECHECK_TIMEOUT_MS = 2000;

const KeptFacts = Schema.Struct({
  checkedAt: Schema.Number,
  isPro: Schema.Boolean,
});
type KeptFacts = typeof KeptFacts.Type;
const decodeFacts = Schema.decodeUnknownOption(
  Schema.fromJsonString(KeptFacts)
);

export interface FactsContext {
  env: ReadEnv;
  global: GlobalDb;
  now: number;
  teakUserId: string;
}

export const vaultIsDeleting = Effect.fnUntraced(function* (
  vault: Pick<VaultDb, "sql">
) {
  return (yield* readMeta(vault, DELETING_KEY)) !== undefined;
});

/**
 * Marks the vault as being deleted, which every write sees from its next
 * transaction on. Deletion's stages run only once this is in.
 */
export const markVaultDeleting = Effect.fnUntraced(function* (
  vault: Pick<VaultDb, "sql">,
  now: number
) {
  yield* addMeta(vault, DELETING_KEY, String(now));
  yield* forgetAccountFacts(vault);
});

/**
 * Drops the kept facts, so the next write reads D1. Leaves a mark of its own
 * in their place: a read of D1 already on its way then finds the value it
 * started from gone, and doesn't keep what may be the old answer.
 */
export const forgetAccountFacts = (vault: Pick<VaultDb, "sql">) =>
  writeMeta(vault, FACTS_KEY, `forgotten:${newDocumentId()}`);

const keepFacts = (
  vault: Pick<VaultDb, "sql">,
  replacing: string | undefined,
  facts: KeptFacts
) => {
  const value = JSON.stringify(facts);
  return replacing === undefined
    ? addMeta(vault, FACTS_KEY, value)
    : Effect.asVoid(
        vaultRun(
          vault.sql`UPDATE vault_meta SET value = ${value} WHERE key = ${FACTS_KEY} AND value = ${replacing}`
        )
      );
};

const factsAreCurrent = Effect.fnUntraced(function* (
  vault: VaultDb,
  { checkedAt, isPro }: KeptFacts,
  now: number
) {
  const age = now - checkedAt;
  if (age < 0 || age >= FACTS_TTL_MS) {
    return false;
  }
  // Someone who just paid must not be told they're out of cards because the
  // vault wasn't: at the limit, "free" is checked again.
  return (
    isPro ||
    age < AT_LIMIT_TTL_MS ||
    (yield* readFreeCardAllowance({ vault })).cardCount < FREE_TIER_LIMIT
  );
});

/** The account as D1 has it, read side by side: D1 can be far away. */
const factsFromD1 = Effect.fn("account.factsFromD1")(function* (
  ctx: FactsContext
) {
  const { sql } = ctx.global;
  const [[deletion], [owner], isPro] = yield* Effect.all(
    [
      asGlobalFailure(
        sql`SELECT id FROM account_deletion_states WHERE user_id = ${ctx.teakUserId} LIMIT 1`
      ),
      asGlobalFailure(
        sql<{
          deletedAt: number | null;
        }>`SELECT deleted_at AS "deletedAt" FROM users WHERE teak_user_id = ${ctx.teakUserId} LIMIT 1`
      ),
      isProAccount(ctx, ctx.teakUserId),
    ],
    { concurrency: "unbounded" }
  );
  const deleting = deletion !== undefined;
  const closed = deleting || (owner?.deletedAt ?? null) !== null;
  return { closed, deleting, isPro, live: owner !== undefined && !closed };
});

/**
 * The account facts a write needs: the vault's own while they're current,
 * else D1's, kept for the next write. With D1 down, facts the vault has kept
 * still stand, however old; only a vault with none fails.
 */
export const writeAccount = Effect.fn("writeAccount")(function* (
  vault: VaultDb,
  ctx: FactsContext
): Effect.fn.Return<WriteAccount, GlobalDatabaseFailed> {
  const held = yield* readMeta(vault, FACTS_KEY);
  const kept = Option.getOrUndefined(decodeFacts(held));
  const entitled = (isPro: boolean) => isPro || billingDisabled(ctx);
  const fromVault = (facts: KeptFacts): WriteAccount => ({
    closed: false,
    deleting: false,
    hasPremium: entitled(facts.isPro),
  });
  if (kept && (yield* factsAreCurrent(vault, kept, ctx.now))) {
    return fromVault(kept);
  }
  const fromD1 = factsFromD1(ctx).pipe(
    Effect.tap(({ isPro, live }) =>
      live ? keepFacts(vault, held, { checkedAt: ctx.now, isPro }) : Effect.void
    ),
    Effect.map(
      ({ closed, deleting, isPro }): WriteAccount => ({
        closed,
        deleting,
        hasPremium: entitled(isPro),
      })
    )
  );
  if (!kept) {
    return yield* fromD1;
  }
  return yield* fromD1.pipe(
    Effect.timeout(RECHECK_TIMEOUT_MS),
    Effect.catch((error) =>
      Effect.logWarning("[account] D1 unavailable, using the vault's facts", {
        error,
      }).pipe(Effect.as(fromVault(kept)))
    )
  );
});

/**
 * Tells the vault its account changed in D1: what it kept is dropped, and
 * what D1 has now is kept instead.
 */
export const refreshAccountFacts = Effect.fn("account.refreshFacts")(function* (
  vault: VaultDb,
  ctx: FactsContext
) {
  yield* forgetAccountFacts(vault);
  yield* writeAccount(vault, ctx);
});
