import { beforeEach, describe, expect, it } from "@teak/effect-test";
import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import { POLAR_PLAN_IDS } from "@teak/shared/polarPlans";
import { Effect } from "effect";
import * as globalSchema from "../global/schema";
import { testGlobal, updateRows } from "../test/storage";
import {
  putActiveCards,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { type WatchedD1, watchedD1 } from "../test/watchedD1";
import { writeApp } from "../test/writeCalls";
import { eq } from "../vault/sqlExpr";
import type { WriteAccount } from "../writes/context";
import { vaultWrite } from "../writes/run";
import {
  AT_LIMIT_TTL_MS,
  FACTS_TTL_MS,
  forgetAccountFacts,
  markVaultDeleting,
  refreshAccountFacts,
  vaultIsDeleting,
} from "./facts";

// What a write knows of its account comes from the vault, not D1: how often
// D1 is asked, and that nothing D1 learns (a plan, a deletion) is missed.

const NOW = 1_800_000_000_000;
const PRODUCT = POLAR_PLAN_IDS.production.monthly;

let world: Scenario;
let d1: WatchedD1;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      d1 = watchedD1(world.d1);
      const global = testGlobal(d1.binding);
      world.stores.global = global;
      world.writeStores.global = global;
    })
  )
);

const at = (now: number) => ({
  env: world.env,
  global: world.writeStores.global,
  now,
  teakUserId: TEAK_USER,
});

const accountAt = (now: number) =>
  vaultWrite(world.writeStores, at(now), (ctx) => Effect.succeed(ctx.account));

const goPro = () =>
  Effect.gen(function* () {
    yield* world.put("polar:customers", [
      { id: "cus_1", userId: TEAK_USER, metadata: {} },
    ]);
    yield* world.put("polar:products", [
      {
        id: PRODUCT,
        createdAt: "2026-01-01T00:00:00.000Z",
        modifiedAt: null,
        name: "Pro",
        description: null,
        isRecurring: true,
        isArchived: false,
        organizationId: "org_1",
        prices: [],
        medias: [],
      },
    ]);
    yield* world.put("polar:subscriptions", [
      {
        id: "sub_1",
        customerId: "cus_1",
        createdAt: "2026-12-01T00:00:00.000Z",
        modifiedAt: null,
        amount: 500,
        currency: "usd",
        recurringInterval: "month",
        status: "active",
        currentPeriodStart: "2026-12-01T00:00:00.000Z",
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        startedAt: null,
        endedAt: null,
        productId: PRODUCT,
        checkoutId: null,
        metadata: {},
      },
    ]);
  });

const OPEN: WriteAccount = {
  closed: false,
  deleting: false,
  hasPremium: false,
};

describe("a write's account facts", () => {
  it.live("ask D1 once, then come from the vault", () =>
    Effect.gen(function* () {
      expect(yield* accountAt(NOW)).toEqual(OPEN);
      expect(d1.asked).toBeGreaterThan(0);
      d1.asked = 0;
      expect(yield* accountAt(NOW + 1000)).toEqual(OPEN);
      expect(yield* accountAt(NOW + FACTS_TTL_MS - 1)).toEqual(OPEN);
      expect(d1.asked).toBe(0);
    })
  );

  it.live("let writes go on while D1 is down, however old they are", () =>
    Effect.gen(function* () {
      yield* accountAt(NOW);
      d1.down = true;
      expect(yield* accountAt(NOW + 1000)).toEqual(OPEN);
      expect(yield* accountAt(NOW + 3 * FACTS_TTL_MS)).toEqual(OPEN);
    })
  );

  it.live("fail a write only when the vault has none and D1 is down", () =>
    Effect.gen(function* () {
      d1.down = true;
      const failed = yield* Effect.flip(accountAt(NOW));
      expect(failed).toMatchObject({ _tag: "GlobalDatabaseFailed" });
    })
  );

  it.live("follow a plan change the vault is told of at once", () =>
    Effect.gen(function* () {
      expect((yield* accountAt(NOW)).hasPremium).toBe(false);
      yield* goPro();
      expect((yield* accountAt(NOW + 1)).hasPremium).toBe(false);
      yield* refreshAccountFacts(world.writeStores.vault, at(NOW + 2));
      d1.asked = 0;
      expect((yield* accountAt(NOW + 3)).hasPremium).toBe(true);
      expect(d1.asked).toBe(0);
    })
  );

  it.live("find a plan change nobody told the vault of within hours", () =>
    Effect.gen(function* () {
      yield* accountAt(NOW);
      yield* goPro();
      expect((yield* accountAt(NOW + FACTS_TTL_MS)).hasPremium).toBe(true);
    })
  );

  it.live("are checked again before the card limit refuses someone", () =>
    Effect.gen(function* () {
      yield* putActiveCards(world, FREE_TIER_LIMIT);
      yield* accountAt(NOW);
      yield* goPro();
      d1.asked = 0;
      expect((yield* accountAt(NOW + 1)).hasPremium).toBe(false);
      expect(d1.asked).toBe(0);
      expect((yield* accountAt(NOW + AT_LIMIT_TTL_MS)).hasPremium).toBe(true);
    })
  );

  it.live("don't keep an answer D1 gave before the plan changed", () =>
    Effect.gen(function* () {
      const { vault } = world.writeStores;
      // The webhook lands while a write's own read of D1 is on its way.
      d1.beforeAnswer = () => Effect.runSync(forgetAccountFacts(vault));
      yield* accountAt(NOW);
      yield* goPro();
      expect((yield* accountAt(NOW + 1)).hasPremium).toBe(true);
    })
  );

  it.live("aren't kept for an account D1 has closed", () =>
    Effect.gen(function* () {
      yield* updateRows(
        testGlobal(world.d1),
        globalSchema.users,
        { deletedAt: NOW },
        eq(globalSchema.users.teakUserId, TEAK_USER)
      );
      const closed = { ...OPEN, closed: true };
      expect(yield* accountAt(NOW)).toEqual(closed);
      d1.asked = 0;
      expect(yield* accountAt(NOW + 1)).toEqual(closed);
      expect(d1.asked).toBeGreaterThan(0);
    })
  );
});

describe("a deletion", () => {
  it.live("closes the account to a write that was already waiting", () =>
    Effect.gen(function* () {
      const { vault } = world.writeStores;
      d1.beforeAnswer = () => Effect.runSync(markVaultDeleting(vault, NOW));
      expect(yield* accountAt(NOW)).toEqual({
        closed: true,
        deleting: true,
        hasPremium: false,
      });
    })
  );

  it.live("closes the account to every later write, D1 up or down", () =>
    Effect.gen(function* () {
      yield* accountAt(NOW);
      yield* writeApp(world, "accountDeletion:deleteMyAccount");
      expect(yield* accountAt(Date.now())).toMatchObject({ deleting: true });
      d1.down = true;
      const saved = yield* writeApp(world, "cards:createCard", {
        content: "Too late",
      });
      expect(saved.status).not.toBe(200);
    })
  );

  it.live("asked for again reaches a vault the first request missed", () =>
    Effect.gen(function* () {
      const { vault } = world.writeStores;
      yield* writeApp(world, "accountDeletion:deleteMyAccount");
      // As if the first request stopped right after D1 took it.
      yield* vault.sql`DELETE FROM vault_meta WHERE key = 'account_deletion'`;
      expect(yield* vaultIsDeleting(vault)).toBe(false);
      yield* writeApp(world, "accountDeletion:deleteMyAccount");
      expect(yield* vaultIsDeleting(vault)).toBe(true);
    })
  );
});
