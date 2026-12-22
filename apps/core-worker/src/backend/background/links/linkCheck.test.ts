import { toWireJson, type Value } from "@teak/api/appApi/wireValue";
import { beforeEach, describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import {
  type FilesLinkCheckResult,
  filesErrorEnvelope,
  filesSuccessEnvelope,
} from "../../../protocol";
import { type AccountContext, accountWriteRun } from "../../account/context";
import {
  appAnswer,
  appFailure,
  appOutcome,
  parseAppArgs,
} from "../../reads/appApi";
import type { ReadEnv } from "../../reads/context";
import { coreOps } from "../../test/coreOps";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, testSession } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import { vaultRun } from "../../vault/vaultSql";
import { refuse } from "../../writes/context";
import { vaultWrite } from "../../writes/run";
import {
  LINK_CHECK_ALIVE_TTL_MS,
  LINK_CHECK_DEAD_TTL_MS,
  type LinkCheckDeps,
  linkCheckWrites,
} from "./linkCheck";

// `card/linkCheck.ts` in the backend: opening a link card answers where to go,
// with a fresh answer reused, one check per card at a time, the Core
// Worker's `check-link` asked otherwise, and what it found recorded
// (`checkCardLinkForOpen`).

let world: Scenario;
let clock: number;
let workerCalls: unknown[];
let workerAnswer: () => Response | Promise<Response>;
let duringWait: (() => Promise<void>) | undefined;
const NOW = Date.now();
const ARCHIVE_KEY = "users/abc123/cards/card1/page-archive/page.html.gz";
const URL = "https://www.example.com/story";

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      clock = NOW;
      duringWait = undefined;
      workerCalls = [];
      workerAnswer = () =>
        workerSays({ outcome: "alive", reason: "ok", httpStatus: 200 });
      world.env.CORE = coreOps({
        fetch: (_url: string, init: RequestInit) =>
          Effect.runPromise(
            Effect.gen(function* () {
              workerCalls.push(JSON.parse(String(init.body)));
              return yield* Effect.promise(() =>
                Promise.resolve(workerAnswer())
              );
            })
          ),
      });
    })
  )
);

const workerSays = (result: FilesLinkCheckResult) =>
  Response.json(filesSuccessEnvelope("req", result));

const deps: LinkCheckDeps = {
  now: () => clock,
  sleep: (ms) =>
    Effect.runPromise(
      Effect.gen(function* () {
        clock += ms;
        yield* Effect.promise(() => Promise.resolve(duringWait?.()));
      })
    ),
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
    read: { ...shared, vault: world.writeStores.vault },
    writing: (work) =>
      teakUserId
        ? vaultWrite(
            world.writeStores,
            { env, global: world.writeStores.global, now: clock, teakUserId },
            work
          )
        : Effect.fail(refuse("UNAUTHENTICATED", "User must be authenticated")),
  };
};

const open = Effect.fnUntraced(function* (
  cardId: unknown,
  { env = world.env, signedIn = true } = {}
) {
  const write = linkCheckWrites(deps)["card/linkCheck:checkCardLinkForOpen"];
  if (!write) {
    throw new Error("missing write");
  }
  const parsed = parseAppArgs(write.args, JSON.stringify({ cardId }));
  let response: ReturnType<typeof appAnswer>;
  if ("answer" in parsed) {
    response = parsed.answer;
  } else {
    response = yield* appOutcome(() =>
      accountWriteRun(write, accountContext(env, signedIn), parsed.args)
    ).pipe(
      Effect.match({
        onFailure: (error) => appFailure(error, "write"),
        onSuccess: (result) =>
          appAnswer(200, toWireJson((result ?? null) as Value)),
      })
    );
  }
  return { status: response.status, body: JSON.parse(response.body) as any };
});

const linkCard = Effect.fnUntraced(function* (
  fields: Record<string, unknown> = {}
) {
  const card = doc("cards", {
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
  yield* world.put("cards", [card]);
  return card._id;
});

const checkRow = (cardId: string, fields: Record<string, unknown>) =>
  world.put("linkChecks", [doc("linkChecks", { cardId, ...fields })]);

const rows = () => documents(world, vault.linkChecks);

const signedArchive = expect.stringMatching(
  new RegExp(
    `^https://files\\.example\\.test/${ARCHIVE_KEY.replaceAll(".", "\\.")}\\?exp=\\d+&sig=[0-9a-f]{64}$`
  )
);

describe("where opening a link goes", () => {
  it.live("a card that isn't a safe link answers unavailable", () =>
    Effect.gen(function* () {
      const note = yield* linkCard({ type: "text", url: undefined });
      const trashed = yield* linkCard({ isDeleted: true, deletedAt: 1 });
      const unsafe = yield* linkCard({ url: "javascript:alert(1)" });
      for (const cardId of [note, trashed, unsafe, "not-a-card"]) {
        expect(yield* open(cardId)).toEqual({
          status: 200,
          body: { target: "unavailable" },
        });
      }
      expect(workerCalls).toEqual([]);
    })
  );

  it.live(
    "a fresh answer is reused: alive opens the original, dead the archive",
    () =>
      Effect.gen(function* () {
        const alive = yield* linkCard();
        yield* checkRow(alive, {
          outcome: "alive",
          reason: "ok",
          httpStatus: 200,
          checkedAt: NOW - LINK_CHECK_ALIVE_TTL_MS + 1000,
        });
        expect((yield* open(alive)).body).toEqual({
          target: "original",
          url: URL,
          outcome: "cached_alive",
          reason: "ok",
        });
        const dead = yield* linkCard();
        yield* checkRow(dead, {
          outcome: "dead",
          reason: "http_404",
          httpStatus: 404,
          checkedAt: NOW - LINK_CHECK_DEAD_TTL_MS + 1000,
        });
        expect((yield* open(dead)).body).toEqual({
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
      })
  );

  it.live(
    "a Worker that fails or declines is unsure, opens the original and keeps no row",
    () =>
      Effect.gen(function* () {
        const cardId = yield* linkCard();
        workerAnswer = () => new Response("nope", { status: 502 });
        expect((yield* open(cardId)).body).toEqual({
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
        expect((yield* open(cardId)).body).toEqual({
          target: "original",
          url: URL,
          outcome: "unsure",
          reason: "worker_declined",
        });
        expect(rows()).toEqual([]);
      })
  );

  it.live(
    "an unsure answer keeps the last outcome and only releases the claim",
    () =>
      Effect.gen(function* () {
        const cardId = yield* linkCard();
        yield* checkRow(cardId, {
          outcome: "dead",
          reason: "dns",
          checkedAt: NOW - LINK_CHECK_DEAD_TTL_MS - 1,
        });
        workerAnswer = () =>
          workerSays({ outcome: "unsure", reason: "timeout" });
        expect((yield* open(cardId)).body).toMatchObject({
          target: "original",
          outcome: "unsure",
          reason: "timeout",
        });
        expect(rows()).toEqual([
          expect.objectContaining({ outcome: "dead", reason: "dns" }),
        ]);
        expect(rows()[0]?.checkingUntil).toBeUndefined();
      })
  );

  it.live("without the Core Worker it opens the original, unsure", () =>
    Effect.gen(function* () {
      const cardId = yield* linkCard();
      expect(
        (yield* open(cardId, { env: { ...world.env, CORE: undefined } })).body
      ).toEqual({
        target: "original",
        url: URL,
        outcome: "unsure",
        reason: "unconfigured",
      });
      expect(rows()).toEqual([]);
    })
  );

  it.live(
    "past 30 checks a minute it opens the original without checking",
    () =>
      Effect.gen(function* () {
        const cards: string[] = [];
        for (let index = 0; index < 31; index += 1) {
          cards.push(yield* linkCard());
        }
        for (const cardId of cards.slice(0, 30)) {
          expect((yield* open(cardId)).body.outcome).toBe("alive");
        }
        expect((yield* open(cards[30])).body).toEqual({
          target: "original",
          url: URL,
          outcome: "unsure",
          reason: "rate_limited",
        });
        expect(workerCalls).toHaveLength(30);
      })
  );

  it.live("while another open checks, it waits for that answer", () =>
    Effect.gen(function* () {
      const cardId = yield* linkCard();
      yield* checkRow(cardId, { checkingUntil: NOW + 5000 });
      duringWait = () =>
        Effect.runPromise(
          Effect.gen(function* () {
            duringWait = undefined;
            yield* vaultWrite(
              world.writeStores,
              {
                env: world.env,
                global: world.writeStores.global,
                now: clock,
                teakUserId: TEAK_USER,
              },
              Effect.fnUntraced(function* (ctx) {
                const [row] = rows();
                yield* ctx.docs.patch(vault.linkChecks, row?._id as string, {
                  outcome: "dead",
                  reason: "http_404",
                  httpStatus: 404,
                  checkedAt: clock,
                  checkingUntil: undefined,
                });
              })
            );
          })
        );
      const waiting = Effect.runPromise(open(cardId));
      expect((yield* Effect.promise(() => waiting)).body).toMatchObject({
        target: "archive",
        outcome: "cached_dead",
        reason: "http_404",
      });
      expect(clock).toBe(NOW + 250);
      expect(workerCalls).toEqual([]);
    })
  );

  it.live(
    "a check still running after the wait opens the original, unsure",
    () =>
      Effect.gen(function* () {
        const cardId = yield* linkCard();
        yield* checkRow(cardId, { checkingUntil: NOW + 60_000 });
        expect((yield* open(cardId)).body).toEqual({
          target: "original",
          url: URL,
          outcome: "unsure",
          reason: "in_flight",
        });
        expect(clock).toBeGreaterThanOrEqual(NOW + 4000);
        expect(workerCalls).toEqual([]);
      })
  );

  it.live("a link edited during its check keeps no row for the old link", () =>
    Effect.gen(function* () {
      const cardId = yield* linkCard();
      workerAnswer = () =>
        Effect.runPromise(
          Effect.gen(function* () {
            yield* vaultWrite(
              world.writeStores,
              {
                env: world.env,
                global: world.writeStores.global,
                now: NOW,
                teakUserId: TEAK_USER,
              },
              Effect.fnUntraced(function* (ctx) {
                yield* ctx.docs.patch(vault.cards, cardId, {
                  url: "https://other.example.com/",
                });
                yield* vaultRun(ctx.vault.sql`DELETE FROM link_checks`);
              })
            );
            return workerSays({
              outcome: "dead",
              reason: "http_404",
              httpStatus: 404,
            });
          })
        );
      expect((yield* open(cardId)).body).toMatchObject({
        target: "archive",
        outcome: "dead",
      });
      expect(rows()).toEqual([]);
    })
  );

  it.live("a card deleted during its check keeps no row", () =>
    Effect.gen(function* () {
      const cardId = yield* linkCard();
      workerAnswer = () =>
        Effect.runPromise(
          Effect.gen(function* () {
            yield* vaultWrite(
              world.writeStores,
              {
                env: world.env,
                global: world.writeStores.global,
                now: NOW,
                teakUserId: TEAK_USER,
              },
              (ctx) => ctx.docs.delete(vault.cards, cardId)
            );
            return workerSays({
              outcome: "alive",
              reason: "ok",
              httpStatus: 200,
            });
          })
        );
      yield* open(cardId);
      expect(rows()).toEqual([]);
    })
  );

  it.live("refuses a signed-out caller, and checks its arguments", () =>
    Effect.gen(function* () {
      const cardId = yield* linkCard();
      expect(yield* open(cardId, { signedIn: false })).toMatchObject({
        status: 401,
        body: { code: "UNAUTHENTICATED" },
      });
      expect((yield* open(42)).status).toBe(400);
    })
  );
});
