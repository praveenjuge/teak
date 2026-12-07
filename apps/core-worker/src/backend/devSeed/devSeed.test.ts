import { beforeEach, describe, expect, test } from "bun:test";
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
import { setUpNewAccount } from "../writes/account/signup";
import { type DevSeedInput, isLocalDevWorker, runDevSeed } from "./packs";
import { DEV_SEED_CARDS } from "./sample";

// The dev seed's local-only guard, `POST /internal/dev/seed`'s refusals with
// the vault faked by a test vault's stores, and the sample pack. The e2e suite
// seeds the ordering, reader-mix, dead-links, page-archive-mix and
// link-transcripts packs and checks what they make.

const TOKEN = "admin-token-for-tests";
const LOCAL = {
  WORKOS_API_BASE_URL: "http://localhost:8085",
};

let world: Scenario;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

const localEnv = (extra: Partial<BackgroundEnv> = {}) =>
  ({ ...world.env, ...LOCAL, ...extra }) as BackgroundEnv;

const seed = (input: DevSeedInput, env: BackgroundEnv = localEnv()) =>
  runDevSeed(backgroundContext(world.writeStores, env, TEAK_USER), input);

const cards = () => documents(world, vault.cards);

/** A first sign-in's getting-started cards, without their files. */
const signUp = async () => {
  await backgroundContext(world.writeStores, localEnv(), TEAK_USER).write(
    (ctx) => {
      setUpNewAccount(ctx, {
        email: "reader@example.com",
        teakUserId: TEAK_USER,
      });
      insertOnboardingCards(ctx, { createdAt: ctx.now, stored: [] });
    }
  );
};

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

  test("takes a Worker on the emulator", () => {
    expect(isLocalDevWorker(LOCAL)).toBe(true);
  });
});

describe("POST /internal/dev/seed", () => {
  const app = createApp();
  const post = (body: unknown, env: Partial<Env>) =>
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
        // nosemgrep: codacy.yaml.security.hard-coded-tokens
        TEAK_API_ADMIN_TOKEN: TOKEN,
        USER_VAULT: {
          getByName: (teakUserId: string) => ({
            runDevSeed: (id: string, input: DevSeedInput) => {
              expect(id).toBe(teakUserId);
              return seed(input);
            },
          }),
        },
        ...env,
      } as unknown as Env
    );

  test("refuses a Worker that isn't clearly local", async () => {
    const body = { workosUserId: USER_ID, pack: "sample" };
    expect((await post(body, {})).status).toBe(403);
    expect(
      (
        await post(body, {
          ...LOCAL,
          WORKOS_API_BASE_URL: "https://api.workos.com",
        })
      ).status
    ).toBe(403);
    expect(cards()).toEqual([]);
  });

  test("answers a user with no account, an unknown pack and a bad body", async () => {
    const missing = await post(
      { workosUserId: "user_01NOBODY", pack: "sample" },
      LOCAL
    );
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: string }).error).toContain(
      "sign in with it once"
    );
    const unknown = await post({ workosUserId: USER_ID, pack: "nope" }, LOCAL);
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { error: string }).error).toContain(
      "reader-mix"
    );
    expect(
      (
        await post(
          { workosUserId: USER_ID, pack: "dead-links", origin: "ftp://x" },
          LOCAL
        )
      ).status
    ).toBe(400);
  });
});

describe("sample", () => {
  test("seeds once on a new account, then answers already_seeded", async () => {
    await signUp();
    const onboarding = cards().length;
    expect(onboarding).toBeGreaterThan(0);
    expect(await seed({ pack: "sample", page: 0 })).toEqual({
      status: "seeded",
      cards: DEV_SEED_CARDS.length,
    });
    expect(cards()).toHaveLength(onboarding + DEV_SEED_CARDS.length);
    // Its links are processed as a save would process them.
    const links = cards().filter(
      (card) => card.type === "link" && card.onboarding === undefined
    );
    expect(links.every((card) => card.metadataStatus === "pending")).toBe(true);
    const runs = documents(world, vault.workflowDispatches).filter(
      (row) => row.kind === "cardProcessing"
    );
    expect(runs.length).toBeGreaterThanOrEqual(links.length);
    expect(cards().find((card) => card.isDeleted)?.content).toBe(
      "Old draft I meant to throw away."
    );

    expect(await seed({ pack: "sample", page: 0 })).toEqual({
      status: "already_seeded",
      cards: 0,
    });
    expect(cards()).toHaveLength(onboarding + DEV_SEED_CARDS.length);
  });
});
