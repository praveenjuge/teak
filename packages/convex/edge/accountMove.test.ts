import polarTest from "@convex-dev/polar/test";
import counterTest from "@convex-dev/sharded-counter/test";
import apiKeysTest from "@vllnt/convex-api-keys/test";
import { ConvexError, type Value } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorkosOwner } from "../__tests__/helpers/workosOwner.test-utils";
import { api, internal } from "../_generated/api";
import { UPDATE_REQUIRED_ERROR } from "../movedAccount";
import {
  type Backend,
  newBackend,
  workosClaims,
  workosIdentity,
} from "./helpers.testUtils";

const OWNER = "moved-owner";
const API_MOVED = {
  code: "FORBIDDEN",
  error:
    "This account has moved to Teak's new servers. Send requests to https://teakvault.com/api.",
};

beforeEach(() => {
  vi.stubEnv("SITE_URL", "https://app.teakvault.com");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const setup = async () => {
  const t = newBackend();
  polarTest.register(t);
  apiKeysTest.register(t);
  counterTest.register(t, "apiKeys/shardedCounter");
  const workosUserId = await seedWorkosOwner(t, OWNER);
  const owner = t.withIdentity(workosIdentity(workosUserId, OWNER));
  return { t, owner, workosUserId };
};

const setMoved = (t: Backend, moved: boolean) =>
  t.mutation(internal.accountMove.setMovedToCloudflare, {
    teakUserId: OWNER,
    moved,
  });

const ownerRow = (t: Backend) =>
  t.run((ctx) =>
    ctx.db
      .query("users")
      .withIndex("by_teakUserId", (q) => q.eq("teakUserId", OWNER))
      .unique()
  );

const cardCount = (t: Backend) =>
  t.run(
    async (ctx) =>
      (
        await ctx.db
          .query("cards")
          .withIndex("by_created", (q) => q.eq("userId", OWNER))
          .take(100)
      ).length
  );

/** The error data a call failed with, as old apps read it. */
const refusal = async (call: Promise<unknown>) => {
  const error = await call.then(
    () => null,
    (caught: unknown) => caught
  );
  expect(error).toBeInstanceOf(ConvexError);
  return (error as ConvexError<Value>).data;
};

describe("a moved account on Convex", () => {
  test("every query, mutation and action answers Update Teak, and nothing is written", async () => {
    const { t, owner } = await setup();
    await owner.mutation(api.cards.createCard, { content: "Before the move" });
    expect(await owner.query(api.auth.getCurrentUser, {})).toMatchObject({
      _id: OWNER,
    });

    await setMoved(t, true);

    expect(await refusal(owner.query(api.auth.getCurrentUser, {}))).toEqual(
      UPDATE_REQUIRED_ERROR
    );
    expect(await refusal(owner.query(api.cards.getCards, {}))).toEqual(
      UPDATE_REQUIRED_ERROR
    );
    expect(
      await refusal(
        owner.mutation(api.cards.createCard, { content: "After the move" })
      )
    ).toEqual(UPDATE_REQUIRED_ERROR);
    // An action resolves the owner through `ctx.runQuery`; the error keeps
    // its data on the way out.
    expect(
      await refusal(
        owner.action(api.securitySessions.listAuthkitSessions, {
          paginationOpts: { numItems: 10, cursor: null },
        })
      )
    ).toEqual(UPDATE_REQUIRED_ERROR);
    expect(await cardCount(t)).toBe(1);
  });

  test("sign-in lets an old build through without a write, and its first read answers Update Teak", async () => {
    const { t, workosUserId } = await setup();
    await setMoved(t, true);
    const before = await ownerRow(t);

    const signingIn = t.withIdentity(
      workosClaims(workosUserId, {
        sid: "session_newer",
        email: "renamed@example.test",
        first_name: "Renamed",
      })
    );
    expect(
      await signingIn.mutation(api.workosBootstrap.ensureUser, {})
    ).toEqual({ status: "ok", teakUserId: OWNER });
    expect(await ownerRow(t)).toEqual(before);
    expect(await refusal(signingIn.query(api.cards.getCards, {}))).toEqual(
      UPDATE_REQUIRED_ERROR
    );
  });

  test("the app API answers 403 with the code and words old apps show", async () => {
    const { t, owner } = await setup();
    await setMoved(t, true);

    const response = await owner.fetch("/app/auth/getCurrentUser", {
      method: "POST",
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      code: UPDATE_REQUIRED_ERROR.code,
      error: UPDATE_REQUIRED_ERROR.message,
    });
  });

  test("the public API and MCP refuse its API keys with a clear 403", async () => {
    const { t, owner } = await setup();
    const { key } = await owner.mutation(api.apiKeys.createUserApiKey, {
      name: "Before the move",
    });
    await setMoved(t, true);
    const authorization = { Authorization: `Bearer ${key}` };

    const me = await t.fetch("/v1/me", { headers: authorization });
    expect(me.status).toBe(403);
    expect(await me.json()).toEqual(API_MOVED);

    const save = await t.fetch("/v1/cards", {
      method: "POST",
      headers: { ...authorization, "Content-Type": "application/json" },
      body: JSON.stringify({ content: "Through the API" }),
    });
    expect(save.status).toBe(403);
    expect(await save.json()).toEqual(API_MOVED);

    const mcp = await t.fetch("/mcp", {
      method: "POST",
      headers: {
        ...authorization,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcp.status).toBe(403);
    expect(await mcp.json()).toMatchObject(API_MOVED);
    expect(await cardCount(t)).toBe(0);
  });

  test("marking keeps the first move time, and clearing it lets the account back in", async () => {
    const { t, owner } = await setup();
    const first = await setMoved(t, true);
    expect(first.movedToCloudflareAt).toEqual(expect.any(Number));
    expect(await setMoved(t, true)).toEqual(first);

    expect(await setMoved(t, false)).toEqual({
      teakUserId: OWNER,
      movedToCloudflareAt: null,
    });
    expect((await ownerRow(t))?.movedToCloudflareAt).toBeUndefined();
    await owner.mutation(api.cards.createCard, { content: "Back on Convex" });
    expect(await cardCount(t)).toBe(1);
  });
});

describe("what teak-api's router and move job read", () => {
  test("findAccount, moveFacts and listAccountsPage name the account and where its files live", async () => {
    vi.stubEnv("R2_KEY_PREFIX", "dev/");
    const { t, workosUserId } = await setup();
    expect(
      await t.query(internal.accountMove.findAccount, { workosUserId })
    ).toEqual({ teakUserId: OWNER, moved: false });
    expect(
      await t.query(internal.accountMove.findAccount, {
        workosUserId: "user_UNKNOWN",
      })
    ).toBeNull();

    const facts = await t.query(internal.accountMove.moveFacts, {
      teakUserId: OWNER,
    });
    expect(facts).toMatchObject({
      filesKeyPrefix: "dev/",
      moved: false,
      workosUserId,
    });
    expect(facts?.vectorNamespace).toEqual(expect.any(String));
    expect(
      await t.query(internal.accountMove.moveFacts, { teakUserId: "nobody" })
    ).toBeNull();

    await setMoved(t, true);
    const page = await t.query(internal.accountMove.listAccountsPage, {
      paginationOpts: { cursor: null, numItems: 10 },
    });
    expect(page.isDone).toBe(true);
    expect(page.accounts).toContainEqual({
      teakUserId: OWNER,
      workosUserId,
      moved: true,
    });
  });

  test("trash cleanup passes over a moved account's cards and leaves their files", async () => {
    const { t, owner } = await setup();
    const cardId = await owner.mutation(api.cards.createCard, {
      content: "In the trash",
    });
    await t.run((ctx) =>
      ctx.db.patch("cards", cardId, { isDeleted: true, deletedAt: 1 })
    );
    const pending = async () =>
      (
        await t.query(internal.card.trashCleanup.getCardsPendingCleanup, {
          cursor: null,
          olderThan: Date.now(),
          limit: 10,
        })
      ).cards;
    expect(await pending()).toEqual([{ _id: cardId }]);

    await setMoved(t, true);
    expect(await pending()).toEqual([]);
    expect(
      await t.mutation(internal.card.trashCleanup.cleanupDeletedCard, {
        cardId,
        cutoff: Date.now(),
      })
    ).toEqual({ deleted: false });
    expect(await cardCount(t)).toBe(1);
  });
  test("after a rolled-back move, cards left unfinished start over, and only then", async () => {
    const { t, owner } = await setup();
    const unfinished = await owner.mutation(api.cards.createCard, {
      content: "Half processed",
    });
    const finished = await owner.mutation(api.cards.createCard, {
      content: "Done",
    });
    await t.run(async (ctx) => {
      await ctx.db.patch("cards", unfinished, {
        processingStatus: {
          metadata: { status: "in_progress", startedAt: 1 },
        },
      });
      await ctx.db.patch("cards", finished, { processingStatus: {} });
    });
    const rev = async () =>
      (await t.run((ctx) => ctx.db.get("cards", unfinished)))?.processingRev;
    const before = await rev();
    const restart = () =>
      t.mutation(internal.accountMove.restartUnfinishedCards, {
        teakUserId: OWNER,
        cardIds: [unfinished, finished, "not-a-card"],
      });

    // Still fenced: nothing restarts.
    await setMoved(t, true);
    expect(await restart()).toEqual([]);
    expect(await rev()).toBe(before);

    await setMoved(t, false);
    expect(await restart()).toEqual([unfinished]);
    expect(await rev()).toBe((before ?? 0) + 1);
  });
});
