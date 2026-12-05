import { beforeEach, describe, expect, test } from "bun:test";
import {
  type FilesLinkCheckResult,
  filesErrorEnvelope,
  filesSuccessEnvelope,
} from "@teak/files-protocol";
import { convexToJson, type Value } from "convex/values";
import { appAnswer, appFailure, parseAppArgs } from "../../reads/appApi";
import type { ReadEnv } from "../../reads/context";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, testSession } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import type { AccountContext } from "../../writes/account/context";
import { refuse } from "../../writes/context";
import { runWrite } from "../../writes/run";
import {
  LINK_CHECK_ALIVE_TTL_MS,
  LINK_CHECK_DEAD_TTL_MS,
  type LinkCheckDeps,
  linkCheckWrites,
} from "./linkCheck";

// `card/linkCheck.ts` on teak-api: opening a link card answers where to go,
// with a fresh answer reused, one check per card at a time, the Core
// Worker's `check-link` asked otherwise, and what it found recorded, as
// Convex answers `checkCardLinkForOpen`.

let world: Scenario;
let clock: number;
let workerCalls: unknown[];
let workerAnswer: () => Response | Promise<Response>;
/** What happens while an open waits: another open's check landing. */
let duringWait: (() => Promise<void>) | undefined;
const NOW = Date.now();
const ARCHIVE_KEY = "users/abc123/cards/card1/page-archive/page.html.gz";
const URL = "https://www.example.com/story";

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
  clock = NOW;
  duringWait = undefined;
  workerCalls = [];
  workerAnswer = () =>
    workerSays({ outcome: "alive", reason: "ok", httpStatus: 200 });
  world.env.CORE = {
    fetch: async (_url: string, init: RequestInit) => {
      workerCalls.push(JSON.parse(String(init.body)));
      return await workerAnswer();
    },
  } as unknown as Fetcher;
});

const workerSays = (result: FilesLinkCheckResult) =>
  Response.json(filesSuccessEnvelope("req", result));

const deps: LinkCheckDeps = {
  now: () => clock,
  sleep: async (ms) => {
    clock += ms;
    await duringWait?.();
  },
};

const accountContext = (env: ReadEnv, signedIn: boolean): AccountContext => {
  const teakUserId = signedIn ? TEAK_USER : null;
  const session = signedIn ? testSession(TEAK_USER) : null;
  const shared = {
    env,
    global: world.writeStores.global,
    now: clock,
    requestUrl: "https://api.teakvault.com/app",
    session,
    teakUserId,
  };
  return {
    ...shared,
    read: { ...shared, shadow: false, vault: world.writeStores.vault },
    vault: (work) => {
      if (!teakUserId) {
        throw refuse("UNAUTHENTICATED", "User must be authenticated");
      }
      return runWrite(
        world.writeStores,
        { env, global: world.writeStores.global, now: clock, teakUserId },
        work
      );
    },
  };
};

/** Runs the account write as `runAccountWrite` does, in the app envelope. */
const open = async (
  cardId: unknown,
  { env = world.env, signedIn = true } = {}
) => {
  const write = linkCheckWrites(deps)["card/linkCheck:checkCardLinkForOpen"];
  if (!write) {
    throw new Error("missing write");
  }
  const parsed = parseAppArgs(write.args, JSON.stringify({ cardId }));
  let response: ReturnType<typeof appAnswer>;
  if ("answer" in parsed) {
    response = parsed.answer;
  } else {
    try {
      const result = await write.run(
        accountContext(env, signedIn),
        parsed.args
      );
      response = appAnswer(200, convexToJson((result ?? null) as Value));
    } catch (error) {
      response = appFailure(error, "write");
    }
  }
  return { status: response.status, body: JSON.parse(response.body) as any };
};

const linkCard = async (fields: Record<string, unknown> = {}) => {
  const card = doc("cards", {
    userId: TEAK_USER,
    type: "link",
    content: URL,
    url: URL,
    createdAt: 1000,
    updatedAt: 1000,
    pageArchive: {
      storageKey: ARCHIVE_KEY,
      bytes: 2048,
      kind: "full",
      source: "server",
      capturedAt: 5000,
      sourceUrl: "https://www.example.com/story?ref=1",
    },
    ...fields,
  });
  await world.put("cards", [card]);
  return card._id;
};

const checkRow = async (cardId: string, fields: Record<string, unknown>) =>
  await world.put("linkChecks", [
    doc("linkChecks", { cardId, userId: TEAK_USER, ...fields }),
  ]);

const rows = () => documents(world, vault.linkChecks);

const signedArchive = expect.stringMatching(
  new RegExp(
    `^https://files\\.example\\.test/${ARCHIVE_KEY.replaceAll(".", "\\.")}\\?exp=\\d+&sig=[0-9a-f]{64}$`
  )
);

describe("where opening a link goes", () => {
  test("a card that isn't the caller's link answers unavailable", async () => {
    const note = await linkCard({ type: "text", url: undefined });
    const trashed = await linkCard({ isDeleted: true, deletedAt: 1 });
    const theirs = await linkCard({ userId: "someone_else" });
    const unsafe = await linkCard({ url: "javascript:alert(1)" });
    for (const cardId of [note, trashed, theirs, unsafe, "not-a-card"]) {
      expect(await open(cardId)).toEqual({
        status: 200,
        body: { target: "unavailable" },
      });
    }
    expect(workerCalls).toEqual([]);
  });

  test("a link with no archived copy opens the original, unchecked", async () => {
    const cardId = await linkCard({ pageArchive: undefined });
    expect((await open(cardId)).body).toEqual({ target: "original", url: URL });
    expect(workerCalls).toEqual([]);
    expect(rows()).toEqual([]);
  });

  test("a fresh answer is reused: alive opens the original, dead the archive", async () => {
    const alive = await linkCard();
    await checkRow(alive, {
      outcome: "alive",
      reason: "ok",
      httpStatus: 200,
      checkedAt: NOW - LINK_CHECK_ALIVE_TTL_MS + 1000,
    });
    expect((await open(alive)).body).toEqual({
      target: "original",
      url: URL,
      outcome: "cached_alive",
      reason: "ok",
    });
    const dead = await linkCard();
    await checkRow(dead, {
      outcome: "dead",
      reason: "http_404",
      httpStatus: 404,
      checkedAt: NOW - LINK_CHECK_DEAD_TTL_MS + 1000,
    });
    expect((await open(dead)).body).toEqual({
      target: "archive",
      url: URL,
      archiveUrl: signedArchive,
      capturedAt: 5000,
      kind: "full",
      sourceHost: "example.com",
      outcome: "cached_dead",
      reason: "http_404",
    });
    expect(workerCalls).toEqual([]);
  });

  test("a stale answer is checked again, and a dead page opens the archive", async () => {
    const cardId = await linkCard();
    await checkRow(cardId, {
      outcome: "dead",
      reason: "http_404",
      httpStatus: 404,
      checkedAt: NOW - LINK_CHECK_DEAD_TTL_MS - 1,
    });
    workerAnswer = () =>
      workerSays({ outcome: "dead", reason: "http_410", httpStatus: 410 });
    expect((await open(cardId)).body).toEqual({
      target: "archive",
      url: URL,
      archiveUrl: signedArchive,
      capturedAt: 5000,
      kind: "full",
      sourceHost: "example.com",
      outcome: "dead",
      reason: "http_410",
    });
    expect(workerCalls).toEqual([
      { op: "check-link", params: { url: URL }, version: 1 },
    ]);
    expect(rows()).toEqual([
      expect.objectContaining({
        cardId,
        userId: TEAK_USER,
        outcome: "dead",
        reason: "http_410",
        httpStatus: 410,
        checkedAt: NOW,
      }),
    ]);
    expect(rows()[0]?.checkingUntil).toBeUndefined();
  });

  test("a first check records an alive page and opens the original", async () => {
    const cardId = await linkCard();
    expect((await open(cardId)).body).toEqual({
      target: "original",
      url: URL,
      outcome: "alive",
      reason: "ok",
    });
    expect(rows()).toEqual([
      expect.objectContaining({
        outcome: "alive",
        reason: "ok",
        httpStatus: 200,
        checkedAt: NOW,
      }),
    ]);
  });

  test("a Worker that fails or declines is unsure, opens the original and keeps no row", async () => {
    const cardId = await linkCard();
    workerAnswer = () => new Response("nope", { status: 502 });
    expect((await open(cardId)).body).toEqual({
      target: "original",
      url: URL,
      outcome: "unsure",
      reason: "worker_error",
    });
    expect(rows()).toEqual([]);
    workerAnswer = () =>
      Response.json(
        filesErrorEnvelope({
          code: "NOT_FOUND",
          message: "no",
          requestId: "req",
        }),
        { status: 404 }
      );
    expect((await open(cardId)).body).toEqual({
      target: "original",
      url: URL,
      outcome: "unsure",
      reason: "worker_declined",
    });
    expect(rows()).toEqual([]);
  });

  test("an unsure answer keeps the last outcome and only releases the claim", async () => {
    const cardId = await linkCard();
    await checkRow(cardId, {
      outcome: "dead",
      reason: "dns",
      checkedAt: NOW - LINK_CHECK_DEAD_TTL_MS - 1,
    });
    workerAnswer = () => workerSays({ outcome: "unsure", reason: "timeout" });
    expect((await open(cardId)).body).toMatchObject({
      target: "original",
      outcome: "unsure",
      reason: "timeout",
    });
    expect(rows()).toEqual([
      expect.objectContaining({ outcome: "dead", reason: "dns" }),
    ]);
    expect(rows()[0]?.checkingUntil).toBeUndefined();
  });

  test("without the Core Worker it opens the original, unsure", async () => {
    const cardId = await linkCard();
    expect(
      (await open(cardId, { env: { ...world.env, CORE: undefined } })).body
    ).toEqual({
      target: "original",
      url: URL,
      outcome: "unsure",
      reason: "unconfigured",
    });
    expect(rows()).toEqual([]);
  });

  test("past 30 checks a minute it opens the original without checking", async () => {
    const cards: string[] = [];
    for (let index = 0; index < 31; index += 1) {
      cards.push(await linkCard());
    }
    for (const cardId of cards.slice(0, 30)) {
      expect((await open(cardId)).body.outcome).toBe("alive");
    }
    expect((await open(cards[30])).body).toEqual({
      target: "original",
      url: URL,
      outcome: "unsure",
      reason: "rate_limited",
    });
    expect(workerCalls).toHaveLength(30);
  });

  test("while another open checks, it waits for that answer", async () => {
    const cardId = await linkCard();
    await checkRow(cardId, { checkingUntil: NOW + 5000 });
    duringWait = async () => {
      duringWait = undefined;
      await runWrite(
        world.writeStores,
        {
          env: world.env,
          global: world.writeStores.global,
          now: clock,
          teakUserId: TEAK_USER,
        },
        (ctx) => {
          const [row] = rows();
          ctx.docs.patch(vault.linkChecks, row?._id as string, {
            outcome: "dead",
            reason: "http_404",
            httpStatus: 404,
            checkedAt: clock,
            checkingUntil: undefined,
          });
        }
      );
    };
    const waiting = open(cardId);
    expect((await waiting).body).toMatchObject({
      target: "archive",
      outcome: "cached_dead",
      reason: "http_404",
    });
    expect(clock).toBe(NOW + 250);
    expect(workerCalls).toEqual([]);
  });

  test("a check still running after the wait opens the original, unsure", async () => {
    const cardId = await linkCard();
    await checkRow(cardId, { checkingUntil: NOW + 60_000 });
    expect((await open(cardId)).body).toEqual({
      target: "original",
      url: URL,
      outcome: "unsure",
      reason: "in_flight",
    });
    expect(clock).toBeGreaterThanOrEqual(NOW + 4000);
    expect(workerCalls).toEqual([]);
  });

  test("a link edited during its check keeps no row for the old link", async () => {
    const cardId = await linkCard();
    workerAnswer = async () => {
      await runWrite(
        world.writeStores,
        {
          env: world.env,
          global: world.writeStores.global,
          now: NOW,
          teakUserId: TEAK_USER,
        },
        (ctx) => {
          ctx.docs.patch(vault.cards, cardId, {
            url: "https://other.example.com/",
          });
          ctx.vault.delete(vault.linkChecks).run();
        }
      );
      return workerSays({
        outcome: "dead",
        reason: "http_404",
        httpStatus: 404,
      });
    };
    expect((await open(cardId)).body).toMatchObject({
      target: "archive",
      outcome: "dead",
    });
    expect(rows()).toEqual([]);
  });

  test("a card deleted during its check keeps no row", async () => {
    const cardId = await linkCard();
    workerAnswer = async () => {
      await runWrite(
        world.writeStores,
        {
          env: world.env,
          global: world.writeStores.global,
          now: NOW,
          teakUserId: TEAK_USER,
        },
        (ctx) => ctx.docs.delete(vault.cards, cardId)
      );
      return workerSays({ outcome: "alive", reason: "ok", httpStatus: 200 });
    };
    await open(cardId);
    expect(rows()).toEqual([]);
  });

  test("refuses a signed-out caller, and checks its arguments", async () => {
    const cardId = await linkCard();
    expect(await open(cardId, { signedIn: false })).toMatchObject({
      status: 401,
      body: { code: "UNAUTHENTICATED" },
    });
    expect((await open(42)).status).toBe(400);
  });
});
