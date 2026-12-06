import { beforeEach, describe, expect, test } from "bun:test";
import { filesSuccessEnvelope } from "@teak/files-protocol";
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
import { DEAD_LINK_CASES } from "./deadLinks";
import { ORDERING_SCENARIO_PAGE_SIZE } from "./ordering";
import { type DevSeedInput, isLocalDevWorker, runDevSeed } from "./packs";
import { READER_MIX } from "./readerMix";
import { DEV_SEED_CARDS } from "./sample";

// The dev seed packs in a test vault, with the Core Worker faked behind
// `CORE` (its signed ops, and the upload route objects are stored through),
// and `POST /internal/dev/seed` with the vault faked by those same stores.

const TOKEN = "admin-token-for-tests";
const LOCAL = {
  TEAK_API_SERVES_WRITES: "true",
  WORKOS_API_BASE_URL: "http://localhost:8085",
};

let world: Scenario;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

/** The Core Worker: takes every upload and op, recording the uploads. */
const fakeCore = () => {
  const puts: string[] = [];
  const fetcher = {
    fetch: (_url: string, init: RequestInit) => {
      if (init.method === "PUT") {
        puts.push(new Headers(init.headers).get("content-type") ?? "");
        return Promise.resolve(
          Response.json(
            filesSuccessEnvelope("test", { etag: "e", key: "k", size: 1 })
          )
        );
      }
      return Promise.resolve(Response.json(filesSuccessEnvelope("test", {})));
    },
  } as unknown as Fetcher;
  return { fetcher, puts };
};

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
    ["no writes", { WORKOS_API_BASE_URL: LOCAL.WORKOS_API_BASE_URL }],
    ["no WorkOS origin", { TEAK_API_SERVES_WRITES: "true" }],
    [
      "production WorkOS",
      {
        TEAK_API_SERVES_WRITES: "true",
        WORKOS_API_BASE_URL: "https://api.workos.com",
      },
    ],
    [
      "a WorkOS origin that isn't loopback",
      {
        TEAK_API_SERVES_WRITES: "true",
        WORKOS_API_BASE_URL: "https://workos.example.com",
      },
    ],
  ])("refuses %s", (_, env) => {
    expect(isLocalDevWorker(env)).toBe(false);
  });

  test("takes a Worker on writes and the emulator", () => {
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

  test("seeds a pack into the WorkOS user's account", async () => {
    const response = await post(
      { workosUserId: USER_ID, pack: "ordering", page: 1 },
      LOCAL
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      status: "seeded",
      cards: ORDERING_SCENARIO_PAGE_SIZE,
    });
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

describe("ordering", () => {
  // Two pages are 400 real card writes, which can outlast bun's 5 s default
  // on a busy CI runner.
  test("seeds 200 cards a page, each page once, and nothing past the last", async () => {
    expect(await seed({ pack: "ordering", page: 0 })).toEqual({
      status: "seeded",
      cards: ORDERING_SCENARIO_PAGE_SIZE,
    });
    expect(await seed({ pack: "ordering", page: 0 })).toEqual({
      status: "already_seeded",
      cards: 0,
    });
    expect(await seed({ pack: "ordering", page: 1 })).toEqual({
      status: "seeded",
      cards: ORDERING_SCENARIO_PAGE_SIZE,
    });
    expect(await seed({ pack: "ordering", page: 5 })).toEqual({
      status: "already_seeded",
      cards: 0,
    });
    const seeded = cards();
    expect(seeded).toHaveLength(2 * ORDERING_SCENARIO_PAGE_SIZE);
    // Index 0 is a note saved on the first day, in Trash and a favorite.
    const first = seeded.find(
      (card) => card.content === "Note #0000 saved 2016-01-01"
    );
    expect(first?.isDeleted).toBe(true);
    expect(first?.isFavorited).toBe(true);
    expect(first?.createdAt).toBe(Date.UTC(2016, 0, 1));
  }, 30_000);
});

describe("reader-mix", () => {
  test("stores the copies and articles, and records the ready ones", async () => {
    const core = fakeCore();
    expect(
      await seed(
        { pack: "reader-mix", page: 0 },
        localEnv({ CORE: core.fetcher })
      )
    ).toEqual({
      status: "seeded",
      cards: READER_MIX.length,
    });
    const bySlug = new Map(
      cards().map((card) => [
        new URL(card.url).pathname.replace("/reader/", ""),
        card,
      ])
    );
    const ready = READER_MIX.filter(({ setup }) => "ready" in setup);
    expect(core.puts.filter((type) => type === "text/html")).toHaveLength(
      READER_MIX.length
    );
    expect(core.puts.filter((type) => type === "image/svg+xml")).toHaveLength(
      3
    );
    expect(
      core.puts.filter((type) => type.startsWith("text/markdown"))
    ).toHaveLength(ready.length);

    const longForm = bySlug.get("long-form");
    expect(longForm?.article).toMatchObject({
      status: "ready",
      byline: "Ada Gardener",
      title: "The patient garden: a long read",
    });
    expect(longForm?.article.imageKeys).toHaveLength(3);
    expect(longForm?.pageArchive.kind).toBe("full");
    expect(longForm?.processingStatus.archive.status).toBe("completed");
    expect(bySlug.get("text-only")?.pageArchive.kind).toBe("text_only");
    expect(bySlug.get("truncated")?.article.truncated).toBe(true);
    expect(bySlug.get("arabic")?.article.lang).toBe("ar");
    expect(bySlug.get("product")?.article.status).toBe("none");
    expect(bySlug.get("pending")?.processingStatus.article.status).toBe(
      "pending"
    );
    expect(bySlug.get("failed")?.processingStatus.article.status).toBe(
      "failed"
    );
    expect(bySlug.get("podcast")?.aiTranscriptCharCount).toBeGreaterThan(0);
    // Each ready article is found by its text.
    expect(
      documents(world, vault.cardTextContents).filter(
        (row) => row.kind === "article"
      )
    ).toHaveLength(ready.length);

    expect(
      await seed(
        { pack: "reader-mix", page: 0 },
        localEnv({ CORE: core.fetcher })
      )
    ).toEqual({
      status: "already_seeded",
      cards: 0,
    });
    expect(cards()).toHaveLength(READER_MIX.length);
  });
});

describe("dead-links", () => {
  test("points the links at the origin and stores their copies once", async () => {
    const core = fakeCore();
    const env = localEnv({ CORE: core.fetcher });
    const origin = "http://127.0.0.1:4321/";
    expect(await seed({ pack: "dead-links", page: 0, origin }, env)).toEqual({
      status: "seeded",
      cards: DEAD_LINK_CASES.length,
    });
    const seeded = cards();
    const gone = seeded.find((card) => card.metadataTitle === "Gone: 404");
    expect(gone?.url).toBe("http://127.0.0.1:4321/status/404");
    expect(gone?.pageArchive.source).toBe("server");
    expect(
      seeded.find(
        (card) => card.url === "https://teak-dead-links.invalid/article"
      )
    ).toBeDefined();
    expect(
      seeded.find((card) => card.metadataTitle === "Gone, in Trash")?.isDeleted
    ).toBe(true);
    const copies = DEAD_LINK_CASES.filter((item) => item.archive).length;
    expect(core.puts).toHaveLength(copies);
    const owned =
      await world.stores.global.query.accountStorageObjects.findMany();
    expect(owned).toHaveLength(copies);

    expect(await seed({ pack: "dead-links", page: 0, origin }, env)).toEqual({
      status: "already_seeded",
      cards: 0,
    });
    expect(core.puts).toHaveLength(copies);
  });
});
