import { beforeEach, describe, expect, test } from "bun:test";
import type { AppApiFunctionName } from "@teak/convex/shared/appApiContract";
import { FREE_TIER_LIMIT } from "@teak/convex/shared/constants";
import { convexToJson, type Value } from "convex/values";
import { asc, eq, lte } from "drizzle-orm";
import { appAnswer, appFailure, parseAppArgs } from "../../reads/appApi";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../../test/vaultScenario";
import { documents, writeApp } from "../../test/writeCalls";
import * as vault from "../../vault/schema";
import { runWrite } from "../../writes/run";
import {
  LINK_PASTE_APP_WRITES,
  LINK_PASTE_RETENTION_MS,
  LINK_PASTE_TASK,
  LINK_TASKS,
  sweepFinishedLinkPastes,
} from "./pasteLinks";

// `card/pasteLinks.ts` on teak-api: a paste saves its first ten links in
// the write that starts it, then batch by batch as vault tasks, as Convex
// does with scheduled mutations; its answers and the job's counts match.

let world: Scenario;
// Real time: writes made through the routes (`writeApp`) run at it.
const NOW = Date.now();

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

const prepare = (now: number) => ({
  env: world.env,
  global: world.writeStores.global,
  now,
  teakUserId: TEAK_USER,
});

/** Runs the app write as `runAppWrite` does, answered in the app envelope. */
const callApp = async (name: AppApiFunctionName, args: unknown, now = NOW) => {
  const write = LINK_PASTE_APP_WRITES[name];
  if (!write) {
    throw new Error(`no write ${name}`);
  }
  const parsed = parseAppArgs(write.args, JSON.stringify(args));
  let response: ReturnType<typeof appAnswer>;
  if ("answer" in parsed) {
    response = parsed.answer;
  } else {
    try {
      const result = await runWrite(world.writeStores, prepare(now), (ctx) =>
        write.run(ctx, parsed.args)
      );
      response = appAnswer(200, convexToJson((result ?? null) as Value));
    } catch (error) {
      response = appFailure(error, "write");
    }
  }
  return { status: response.status, body: JSON.parse(response.body) as any };
};

const paste = (urls: string[], now = NOW) =>
  callApp("card/pasteLinks:startLinkPaste", { urls }, now);

/** Runs the due link tasks as the vault's alarm does (`runDueTasks`). */
const runLinkTasks = async (now: number) => {
  const due = world.writeStores.vault
    .select()
    .from(vault.vaultTasks)
    .where(lte(vault.vaultTasks.runAt, now))
    .orderBy(asc(vault.vaultTasks.runAt), asc(vault.vaultTasks.id))
    .all();
  for (const task of due) {
    await runWrite(world.writeStores, prepare(now), (ctx) => {
      ctx.vault
        .delete(vault.vaultTasks)
        .where(eq(vault.vaultTasks.id, task.id))
        .run();
      LINK_TASKS[task.name]?.(ctx, task.args);
    });
  }
  return due.length;
};

/** Runs tasks at `now` until none is due. */
const drainTasks = async (now: number) => {
  while ((await runLinkTasks(now)) > 0) {
    // Each batch queues the next one, due at once.
  }
};

const tasks = () => documents(world, vault.vaultTasks);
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
  test("keeps each safe link once, counts what it left out, and saves the first batch", async () => {
    const started = await paste([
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
        userId: TEAK_USER,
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
  });

  test("the app reads the job's progress as Convex answers it", async () => {
    const started = await paste(links(3));
    const read = await world.writeStores.vault
      .select()
      .from(vault.linkPasteJobs)
      .all();
    expect(read).toHaveLength(1);
    const answer = await import("../../reads/jobs/reads").then(
      ({ JOBS_READS }) =>
        JOBS_READS["card/pasteLinks:getLinkPaste"]?.run(
          {
            env: world.env,
            global: world.writeStores.global,
            now: NOW,
            requestUrl: "https://api.teakvault.com/app",
            session: null,
            shadow: false,
            teakUserId: TEAK_USER,
            vault: world.writeStores.vault,
          },
          { jobId: started.body.jobId }
        )
    );
    expect(answer).toEqual({
      status: "done",
      total: 3,
      processed: 3,
      created: 3,
      resaved: 0,
      failed: 0,
      omittedOverLimit: 0,
      omittedRepeats: 0,
    });
  });

  test("keeps at most 100 links and counts the rest", async () => {
    const started = await paste(links(105));
    expect(started.status).toBe(200);
    expect(jobs()[0]).toMatchObject({
      total: 100,
      omittedOverLimit: 5,
      nextIndex: 10,
      created: 10,
      status: "running",
    });
  });

  test("refuses more than 1000 lines", async () => {
    const refused = await paste(
      Array.from({ length: 1001 }, () => "https://a.example.com")
    );
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({
      code: "INVALID_INPUT",
      error: "Paste at most 1000 lines at a time",
    });
    expect(jobs()).toEqual([]);
  });

  test("refuses a second paste while the first is still saving", async () => {
    await paste(links(15));
    const refused = await paste(links(2, 50));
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
  });

  test("checks its arguments as Convex's validator does", async () => {
    const answer = await callApp("card/pasteLinks:startLinkPaste", {
      urls: "https://a.example.com",
    });
    expect(answer.status).toBe(400);
    expect(answer.body.code).toBe("INVALID_INPUT");
  });
});

describe("saving batches", () => {
  test("saves ten links per write, each later batch as its own vault task", async () => {
    const started = await paste(links(25));
    expect(jobs()[0]).toMatchObject({ nextIndex: 10, status: "running" });
    expect(tasks()).toMatchObject([
      {
        name: LINK_PASTE_TASK,
        runAt: NOW,
        args: { jobId: started.body.jobId },
      },
    ]);
    expect(await runLinkTasks(NOW)).toBe(1);
    expect(jobs()[0]).toMatchObject({ nextIndex: 20, created: 20 });
    expect(await runLinkTasks(NOW)).toBe(1);
    expect(jobs()[0]).toMatchObject({
      nextIndex: 25,
      created: 25,
      status: "done",
      finishedAt: NOW,
    });
    expect(tasks()).toEqual([]);
    expect(cards()).toHaveLength(25);
  });

  test("counts a link already saved as resaved and moves it to the top", async () => {
    const existing = await writeApp(world, "cards:createCard", {
      content: "https://a.example.com/one",
    });
    expect(existing.status).toBe(200);
    const before = cards()[0];
    await paste(
      ["https://a.example.com/one", "https://b.example.com/two"],
      NOW + 60_000
    );
    expect(jobs()[0]).toMatchObject({ created: 1, resaved: 1, status: "done" });
    expect(cards()).toHaveLength(2);
    expect(cards().find((card) => card._id === before?._id)?.savedAt).toBe(
      NOW + 60_000
    );
    expect(events().at(-1)).toMatchObject({
      event: "link_paste_saved",
      properties: { count: 2, created: 1, resaved: 1 },
    });
  });

  test("stops at the free plan's limit and reports it", async () => {
    await world.put("userCardUsage", [
      doc("userCardUsage", {
        userId: TEAK_USER,
        activeCardCount: FREE_TIER_LIMIT,
        isCountExact: true,
        isSaturated: true,
        updatedAt: 1,
      }),
    ]);
    await paste(links(3));
    expect(jobs()[0]).toMatchObject({
      nextIndex: 0,
      created: 0,
      status: "stopped_at_limit",
      finishedAt: NOW,
    });
    expect(cards()).toEqual([]);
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
  });

  test("waits out the card rate limit and picks up where it stopped", async () => {
    const started = await paste(links(35));
    await drainTasks(NOW);
    expect(jobs()[0]).toMatchObject({
      nextIndex: 30,
      created: 30,
      attempts: 0,
      status: "running",
    });
    // A token refills every 2 s at 30 a minute.
    expect(tasks()).toMatchObject([
      {
        name: LINK_PASTE_TASK,
        runAt: NOW + 2000,
        args: { jobId: started.body.jobId },
      },
    ]);
    await drainTasks(NOW + 60_000);
    expect(jobs()[0]).toMatchObject({
      nextIndex: 35,
      created: 35,
      status: "done",
    });
    expect(cards()).toHaveLength(35);
  });

  test("retries a link that failed for no stated reason, then gives up on it", async () => {
    // Two usage rows make every new card's count check throw a plain Error.
    const usage = {
      userId: TEAK_USER,
      activeCardCount: 0,
      isCountExact: true,
      isSaturated: false,
      updatedAt: 1,
    };
    await world.put("userCardUsage", [
      doc("userCardUsage", usage),
      doc("userCardUsage", usage),
    ]);
    await paste(links(1));
    let at = NOW;
    for (const [attempts, delay] of [
      [1, 5000],
      [2, 30_000],
      [3, 120_000],
    ] as const) {
      expect(jobs()[0]).toMatchObject({ attempts, status: "running" });
      at += delay;
      expect(tasks()).toMatchObject([{ runAt: at }]);
      await runLinkTasks(at);
    }
    expect(jobs()[0]).toMatchObject({
      attempts: 0,
      nextIndex: 1,
      failed: 1,
      status: "done",
    });
    expect(cards()).toEqual([]);
    expect(tasks()).toEqual([]);
  });

  test("fails the job, saving nothing, while the account is being deleted", async () => {
    await world.put("accountDeletionStates", [
      doc("accountDeletionStates", { userId: TEAK_USER, startedAt: NOW - 1 }),
    ]);
    await paste(links(2));
    expect(jobs()[0]).toMatchObject({
      nextIndex: 0,
      status: "failed",
      finishedAt: NOW,
    });
    expect(cards()).toEqual([]);
    expect(events()).toEqual([]);
  });
});

describe("sweeping finished pastes", () => {
  const job = (status: string, finishedAt?: number) =>
    doc("linkPasteJobs", {
      userId: TEAK_USER,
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

  test("deletes finished jobs a week after they finished, and only those", async () => {
    const old = NOW - LINK_PASTE_RETENTION_MS - 1;
    const recent = NOW - LINK_PASTE_RETENTION_MS + 1;
    const kept = [job("running"), job("done", recent)];
    await world.put("linkPasteJobs", [
      job("done", old),
      job("stopped_at_limit", old),
      job("failed", old),
      ...kept,
    ]);
    const swept = await runWrite(
      world.writeStores,
      prepare(NOW),
      sweepFinishedLinkPastes
    );
    expect(swept).toEqual({ deleted: 3, more: false });
    expect(jobs().map((row) => row._id)).toEqual(kept.map((row) => row._id));
  });

  test("says a page filled, so the sweep runs again", async () => {
    const old = NOW - LINK_PASTE_RETENTION_MS - 1;
    await world.put(
      "linkPasteJobs",
      Array.from({ length: 201 }, () => job("done", old))
    );
    const first = await runWrite(
      world.writeStores,
      prepare(NOW),
      sweepFinishedLinkPastes
    );
    expect(first).toEqual({ deleted: 200, more: true });
    const second = await runWrite(
      world.writeStores,
      prepare(NOW),
      sweepFinishedLinkPastes
    );
    expect(second).toEqual({ deleted: 1, more: false });
  });
});
