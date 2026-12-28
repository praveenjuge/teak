import { test } from "bun:test";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { setUpNewAccount } from "../account/signup";
import { createApp } from "../app";
import { type BackgroundEnv, backgroundContext } from "../background/context";
import { insertOnboardingCards } from "../background/onboarding";
import type { Env } from "../env";
import { USER_ID } from "../test/authKit";
import {
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { spendLimit } from "../writes/rateLimits";
import { type DevSeedInput, devSeed, isLocalDevWorker } from "./packs";
import { DEV_SEED_CARDS } from "./sample";

const TOKEN = "admin-token-for-tests";
const LOCAL = {
  WORKOS_API_BASE_URL: "http://localhost:8085",
};

let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

const localEnv = (extra: Partial<BackgroundEnv> = {}) =>
  ({ ...world.env, ...LOCAL, ...extra }) as BackgroundEnv;

const seed = (input: DevSeedInput, env: BackgroundEnv = localEnv()) =>
  devSeed(backgroundContext(world.writeStores, env, TEAK_USER), input);

const cards = () => documents(world, vault.cards);

const signUp = Effect.fnUntraced(function* () {
  yield* backgroundContext(world.writeStores, localEnv(), TEAK_USER).writing(
    Effect.fnUntraced(function* (ctx) {
      yield* setUpNewAccount(ctx, {
        email: "reader@example.com",
        teakUserId: TEAK_USER,
      });
      yield* insertOnboardingCards(ctx, { createdAt: ctx.now, stored: [] });
    })
  );
});

describe("isLocalDevWorker", () => {
  test.each([
    ["no WorkOS origin", {}],
    ["production WorkOS", { WORKOS_API_BASE_URL: "https://api.workos.com" }],
    [
      "a WorkOS origin that isn't loopback",
      { WORKOS_API_BASE_URL: "https://workos.example.com" },
    ],
  ])("refuses %s", (_, env) => {
    expect(isLocalDevWorker(env)).toBe(false);
  });

  it("takes a Worker on the emulator", () => {
    expect(isLocalDevWorker(LOCAL)).toBe(true);
  });
});

describe("POST /internal/dev/seed", () => {
  const app = createApp();
  const post = (body: unknown, env: Partial<Env>) =>
    Effect.promise(() =>
      app.request(
        "/internal/dev/seed",
        {
          method: "POST",
          headers: { Authorization: `Bearer ${TOKEN}` },
          body: JSON.stringify(body),
        },
        {
          ...world.env,
          GLOBAL_DB: world.d1,
          TEAK_API_ADMIN_TOKEN: TOKEN,
          USER_VAULT: {
            getByName: (teakUserId: string) => ({
              runDevSeed: (id: string, input: DevSeedInput) => {
                expect(id).toBe(teakUserId);
                return Effect.runPromise(seed(input));
              },
            }),
          },
          ...env,
        } as unknown as Env
      )
    );

  it.live("refuses a Worker that isn't clearly local", () =>
    Effect.gen(function* () {
      const body = { workosUserId: USER_ID, pack: "sample" };
      expect((yield* post(body, {})).status).toBe(403);
      expect(
        (yield* post(body, {
          ...LOCAL,
          WORKOS_API_BASE_URL: "https://api.workos.com",
        })).status
      ).toBe(403);
      expect(cards()).toEqual([]);
    })
  );

  it.live(
    "answers a user with no account, an unknown pack and a bad body",
    () =>
      Effect.gen(function* () {
        const missing = yield* post(
          { workosUserId: "user_01NOBODY", pack: "sample" },
          LOCAL
        );
        expect(missing.status).toBe(404);
        expect(
          ((yield* Effect.promise(() => missing.json())) as { error: string })
            .error
        ).toContain("sign in with it once");
        const unknown = yield* post(
          { workosUserId: USER_ID, pack: "nope" },
          LOCAL
        );
        expect(unknown.status).toBe(400);
        expect(
          ((yield* Effect.promise(() => unknown.json())) as { error: string })
            .error
        ).toContain("reader-mix");
        expect(
          (yield* post(
            { workosUserId: USER_ID, pack: "dead-links", origin: "ftp://x" },
            LOCAL
          )).status
        ).toBe(400);
      })
  );
});

describe("sample", () => {
  it.live("seeds once on a new account, then answers already_seeded", () =>
    Effect.gen(function* () {
      yield* signUp();
      const onboarding = cards().length;
      expect(onboarding).toBeGreaterThan(0);
      expect(yield* seed({ pack: "sample", page: 0 })).toEqual({
        status: "seeded",
        cards: DEV_SEED_CARDS.length,
      });
      expect(cards()).toHaveLength(onboarding + DEV_SEED_CARDS.length);
      // Its links are processed as a save would process them.
      const links = cards().filter(
        (card) => card.type === "link" && card.onboarding === undefined
      );
      expect(links.every((card) => card.metadataStatus === "pending")).toBe(
        true
      );
      const runs = documents(world, vault.workflowDispatches).filter(
        (row) => row.kind === "cardProcessing"
      );
      expect(runs.length).toBeGreaterThanOrEqual(links.length);
      expect(cards().find((card) => card.isDeleted)?.content).toBe(
        "Old draft I meant to throw away."
      );

      expect(yield* seed({ pack: "sample", page: 0 })).toEqual({
        status: "already_seeded",
        cards: 0,
      });
      expect(cards()).toHaveLength(onboarding + DEV_SEED_CARDS.length);
    })
  );
});

describe("no-rate-limits", () => {
  const saves = (count: number) =>
    backgroundContext(world.writeStores, localEnv(), TEAK_USER).writing(
      Effect.fnUntraced(function* (ctx) {
        let allowed = 0;
        for (let save = 0; save < count; save += 1) {
          allowed += (yield* spendLimit(ctx, "cardCreation")).ok ? 1 : 0;
        }
        return allowed;
      })
    );

  it.live("lifts limits already spent, and adds no cards", () =>
    Effect.gen(function* () {
      expect(yield* saves(40)).toBe(30);
      yield* seed({ pack: "no-rate-limits", page: 0 });
      expect(yield* saves(100)).toBe(100);
      expect(cards()).toEqual([]);
    })
  );
});
