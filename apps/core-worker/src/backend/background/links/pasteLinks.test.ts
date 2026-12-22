import type { AppApiFunctionName } from "@teak/api/appApi/contract";
import { toWireJson, type Value } from "@teak/api/appApi/wireValue";
import { beforeEach, describe, expect, it } from "@teak/effect-test";
import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import { Effect } from "effect";
import {
  appAnswer,
  appFailure,
  appOutcome,
  parseAppArgs,
} from "../../reads/appApi";
import {
  doc,
  putActiveCards,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, queuedTasks, runTasks } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import { vaultRun } from "../../vault/vaultSql";
import { vaultWrite } from "../../writes/run";
import {
  LINK_PASTE_APP_WRITES,
  LINK_PASTE_RETENTION_MS,
  LINK_PASTE_TASK,
  sweepFinishedLinkPastes,
} from "./pasteLinks";

let world: Scenario;
const NOW = Date.now();

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

const prepare = (now: number) => ({
  env: world.env,
  global: world.writeStores.global,
  now,
  teakUserId: TEAK_USER,
});

const callApp = Effect.fnUntraced(function* (
  name: AppApiFunctionName,
  args: unknown,
  now = NOW
) {
  const write = LINK_PASTE_APP_WRITES[name];
  if (!write) {
    throw new Error(`no write ${name}`);
  }
  const parsed = parseAppArgs(write.args, JSON.stringify(args));
  let response: ReturnType<typeof appAnswer>;
  if ("answer" in parsed) {
    response = parsed.answer;
  } else {
    response = yield* appOutcome(() =>
      vaultWrite(world.writeStores, prepare(now), (ctx) =>
        write.run(ctx, parsed.args)
      )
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

const paste = (urls: string[], now = NOW) =>
  callApp("card/pasteLinks:startLinkPaste", { urls }, now);

const tasks = () => queuedTasks(world);
const jobs = () => documents(world, vault.linkPasteJobs);
const cards = () => documents(world, vault.cards);
const events = () =>
  documents(world, vault.workflowDispatches)
    .filter((row) => row.kind === "analyticsEvent")
    .map((row) => ({
      event: row.params.event,
      properties: row.params.properties,
    }))
    .filter(({ event }) => event !== "card_created");

const links = (count: number, from = 0) =>
  Array.from(
    { length: count },
    (_, index) => `https://site${from + index}.example.com/page`
  );

describe("starting a paste", () => {
  it.live(
    "keeps each safe link once, counts what it left out, and saves the first batch",
    () =>
      Effect.gen(function* () {
        const started = yield* paste([
          "https://a.example.com/one",
          "",
          "   ",
          "javascript:alert(1)",
          "ftp://files.example.com/x",
          "https://a.example.com/one",
          " https://b.example.com/two ",
        ]);
        expect(started.status).toBe(200);
        expect(started.body).toEqual({ jobId: expect.any(String) });
        expect(jobs()).toMatchObject([
          {
            _id: started.body.jobId,
            urls: ["https://a.example.com/one", "https://b.example.com/two"],
            total: 2,
            omittedOverLimit: 0,
            omittedRepeats: 1,
            omittedUnsafe: 2,
            nextIndex: 2,
            created: 2,
            resaved: 0,
            failed: 2,
            attempts: 0,
            status: "done",
            createdAt: NOW,
            updatedAt: NOW,
            finishedAt: NOW,
          },
        ]);
        expect(cards().map((card) => [card.type, card.url])).toEqual([
          ["link", "https://a.example.com/one"],
          ["link", "https://b.example.com/two"],
        ]);
        expect(events()).toEqual([
          {
            event: "link_paste_saved",
            properties: {
              surface: "backend",
              count: 2,
              created: 2,
              resaved: 0,
              stopped_at_limit: false,
            },
          },
        ]);
        expect(tasks()).toEqual([]);
      })
  );

  it.live("keeps at most 100 links and counts the rest", () =>
    Effect.gen(function* () {
      const started = yield* paste(links(105));
      expect(started.status).toBe(200);
      expect(jobs()[0]).toMatchObject({
        total: 100,
        omittedOverLimit: 5,
        nextIndex: 10,
        created: 10,
        status: "running",
      });
    })
  );

  it.live("refuses more than 1000 lines", () =>
    Effect.gen(function* () {
      const refused = yield* paste(
        Array.from({ length: 1001 }, () => "https://a.example.com")
      );
      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({
        code: "INVALID_INPUT",
        error: "Paste at most 1000 lines at a time",
      });
      expect(jobs()).toEqual([]);
    })
  );

  it.live("refuses a second paste while the first is still saving", () =>
    Effect.gen(function* () {
      yield* paste(links(15));
      const refused = yield* paste(links(2, 50));
      expect(refused.status).toBe(400);
      expect(refused.body).toMatchObject({
        code: "PASTE_ACTIVE",
        error: "Your last pasted links are still being saved",
        data: {
          code: "PASTE_ACTIVE",
          message: "Your last pasted links are still being saved",
        },
      });
      expect(jobs()).toHaveLength(1);
    })
  );
});

describe("saving batches", () => {
  it.live("stops at the free plan's limit and reports it", () =>
    Effect.gen(function* () {
      yield* putActiveCards(world, FREE_TIER_LIMIT);
      yield* paste(links(3));
      expect(jobs()[0]).toMatchObject({
        nextIndex: 0,
        created: 0,
        status: "stopped_at_limit",
        finishedAt: NOW,
      });
      expect(cards()).toHaveLength(FREE_TIER_LIMIT);
      expect(events()).toEqual([
        {
          event: "link_paste_saved",
          properties: {
            surface: "backend",
            count: 3,
            created: 0,
            resaved: 0,
            stopped_at_limit: true,
          },
        },
        {
          event: "card_limit_reached",
          properties: { surface: "backend", source: "paste" },
        },
      ]);
      expect(tasks()).toEqual([]);
    })
  );

  it.live("waits out the card rate limit and picks up where it stopped", () =>
    Effect.gen(function* () {
      const started = yield* paste(links(35));
      yield* runTasks(world, NOW);
      expect(jobs()[0]).toMatchObject({
        nextIndex: 30,
        created: 30,
        attempts: 0,
        status: "running",
      });
      expect(tasks()).toMatchObject([
        {
          name: LINK_PASTE_TASK,
          runAt: NOW + 2000,
          args: { jobId: started.body.jobId },
        },
      ]);
      yield* runTasks(world, NOW + 60_000);
      expect(jobs()[0]).toMatchObject({
        nextIndex: 35,
        created: 35,
        status: "done",
      });
      expect(cards()).toHaveLength(35);
    })
  );

  it.live(
    "retries a link that failed for no stated reason, then gives up on it",
    () =>
      Effect.gen(function* () {
        yield* vaultRun(
          world.stores.vault
            .sql`CREATE TRIGGER refuse_cards BEFORE INSERT ON cards BEGIN SELECT RAISE(ABORT, 'no'); END`
        );
        yield* paste(links(1));
        let at = NOW;
        for (const [attempts, delay] of [
          [1, 5000],
          [2, 30_000],
          [3, 120_000],
        ] as const) {
          expect(jobs()[0]).toMatchObject({ attempts, status: "running" });
          at += delay;
          expect(tasks()).toMatchObject([{ runAt: at }]);
          yield* runTasks(world, at);
        }
        expect(jobs()[0]).toMatchObject({
          attempts: 0,
          nextIndex: 1,
          failed: 1,
          status: "done",
        });
        expect(cards()).toEqual([]);
        expect(tasks()).toEqual([]);
      })
  );

  it.live(
    "fails the job, saving nothing, while the account is being deleted",
    () =>
      Effect.gen(function* () {
        yield* world.put("accountDeletionStates", [
          doc("accountDeletionStates", {
            userId: TEAK_USER,
            startedAt: NOW - 1,
          }),
        ]);
        yield* paste(links(2));
        expect(jobs()[0]).toMatchObject({
          nextIndex: 0,
          status: "failed",
          finishedAt: NOW,
        });
        expect(cards()).toEqual([]);
        expect(events()).toEqual([]);
      })
  );
});

describe("sweeping finished pastes", () => {
  const job = (status: string, finishedAt?: number) =>
    doc("linkPasteJobs", {
      urls: [],
      total: 0,
      omittedOverLimit: 0,
      omittedRepeats: 0,
      omittedUnsafe: 0,
      nextIndex: 0,
      created: 0,
      resaved: 0,
      failed: 0,
      attempts: 0,
      status,
      createdAt: 1,
      updatedAt: 1,
      ...(finishedAt === undefined ? {} : { finishedAt }),
    });

  it.live(
    "deletes finished jobs a week after they finished, and only those",
    () =>
      Effect.gen(function* () {
        const old = NOW - LINK_PASTE_RETENTION_MS - 1;
        const recent = NOW - LINK_PASTE_RETENTION_MS + 1;
        const kept = [job("running"), job("done", recent)];
        yield* world.put("linkPasteJobs", [
          job("done", old),
          job("stopped_at_limit", old),
          job("failed", old),
          ...kept,
        ]);
        const swept = yield* vaultWrite(
          world.writeStores,
          prepare(NOW),
          sweepFinishedLinkPastes
        );
        expect(swept).toEqual({ deleted: 3, more: false });
        expect(jobs().map((row) => row._id)).toEqual(
          kept.map((row) => row._id)
        );
      })
  );

  it.live("says a page filled, so the sweep runs again", () =>
    Effect.gen(function* () {
      const old = NOW - LINK_PASTE_RETENTION_MS - 1;
      yield* world.put(
        "linkPasteJobs",
        Array.from({ length: 201 }, () => job("done", old))
      );
      const first = yield* vaultWrite(
        world.writeStores,
        prepare(NOW),
        sweepFinishedLinkPastes
      );
      expect(first).toEqual({ deleted: 200, more: true });
      const second = yield* vaultWrite(
        world.writeStores,
        prepare(NOW),
        sweepFinishedLinkPastes
      );
      expect(second).toEqual({ deleted: 1, more: false });
    })
  );
});
