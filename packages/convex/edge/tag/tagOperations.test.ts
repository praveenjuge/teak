import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { seedWorkosOwner } from "../../__tests__/helpers/workosOwner.test-utils";
import { api, internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { patchCard } from "../../card/cardWrites";
import {
  CARD_SEARCH_TAG_SYNC_BATCH_SIZE,
  onCardChanged,
  syncCardSearchTagsBatchHandler,
} from "../../card/onCardChanged";
import { TAG_OPERATION_STALL_MS } from "../../shared/tags";
import { countTagsLive, readSettledTagSummary } from "../../tag/tagListing";
import {
  TAG_OPERATION_BATCH_SIZE,
  TAG_OPERATION_MAX_SYNC_WAITS,
  TAG_OPERATION_PASS_DELAY_MS,
} from "../../tag/tagOperations";
import {
  markTagSummaryDirty,
  TAG_SUMMARY_PAGE_ROWS,
} from "../../tag/tagSummary";
import { newBackend, workosIdentity } from "../helpers.testUtils";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
});

type CardSeed = Partial<Omit<Doc<"cards">, "_id" | "_creationTime" | "userId">>;

const setup = async () => {
  const t = newBackend();
  const workosUserId = await seedWorkosOwner(t, "owner");
  const strangerWorkosId = await seedWorkosOwner(t, "stranger");
  const identity = (subject: string, externalId: string) =>
    t.withIdentity(workosIdentity(subject, externalId));
  const owner = identity(workosUserId, "owner");
  const stranger = identity(strangerWorkosId, "stranger");

  const runScheduled = () => t.finishAllScheduledFunctions(vi.runAllTimers);

  const insert = async (seed: CardSeed, userId = "owner") => {
    const id = await t.run(async (ctx) => {
      const cardId = await ctx.db.insert("cards", {
        userId,
        type: "text",
        content: "card",
        createdAt: 1000,
        updatedAt: 1000,
        ...seed,
        savedAt: seed.savedAt ?? seed.createdAt ?? 1000,
      });
      await onCardChanged(ctx, cardId);
      return cardId;
    });
    return id;
  };

  const card = (cardId: Id<"cards">) =>
    t.run((ctx) => ctx.db.get("cards", cardId));

  const start = (
    kind: "rename" | "merge" | "delete",
    from: string,
    to?: string,
    as = owner
  ) => as.mutation(api.tags.startTagOperation, { kind, from, to });

  const summary = () => owner.query(api.tags.listTagSummary, {});

  return { t, owner, stranger, insert, card, start, summary, runScheduled };
};

describe("library-wide tag operations", () => {
  test("rename collapses case variants in user and AI tags, in Trash and Archive too", async () => {
    const { insert, card, start, runScheduled } = await setup();
    const active = await insert({ tags: ["Design", "web"] });
    const trashed = await insert({
      tags: ["DESIGN"],
      isDeleted: true,
      deletedAt: 1000,
    });
    const archived = await insert({
      aiTags: ["design", "ui"],
      isArchived: true,
    });
    const both = await insert({ tags: ["design"], aiTags: ["Design"] });
    const other = await insert({ tags: ["designer"] });
    await runScheduled();

    const operation = await start("rename", "design", "Design Systems");
    expect(operation).toMatchObject({
      kind: "rename",
      from: "design",
      to: "Design Systems",
      status: "running",
      total: 4,
    });
    await runScheduled();

    expect((await card(active))?.tags).toEqual(["Design Systems", "web"]);
    expect((await card(trashed))?.tags).toEqual(["Design Systems"]);
    expect((await card(archived))?.aiTags).toEqual(["Design Systems", "ui"]);
    expect((await card(archived))?.tags).toBeUndefined();
    expect((await card(both))?.tags).toEqual(["Design Systems"]);
    expect((await card(both))?.aiTags).toEqual(["Design Systems"]);
    expect((await card(other))?.tags).toEqual(["designer"]);
  });

  test("progress is recorded and the operation completes", async () => {
    const { owner, insert, start, runScheduled } = await setup();
    const count = TAG_OPERATION_BATCH_SIZE + 5;
    for (let index = 0; index < count; index += 1) {
      await insert({ tags: ["bulk"], createdAt: 1000 + index });
    }
    await insert({ tags: ["unrelated"] });
    await runScheduled();

    const operation = await start("delete", "BULK");
    await runScheduled();
    const done = await owner.query(api.tags.getTagOperation, {
      operationId: operation._id,
    });
    expect(done).toMatchObject({
      status: "completed",
      total: count,
      processed: count,
      changed: count,
    });
    expect(done?.completedAt).toBeTypeOf("number");
    expect(await owner.query(api.tags.getLatestTagOperation, {})).toMatchObject(
      { _id: operation._id, status: "completed" }
    );
  });

  test("merge dedupes and keeps the casing a card already uses for the target", async () => {
    const { insert, card, start, runScheduled } = await setup();
    const hasBoth = await insert({ tags: ["UX", "Research", "ux"] });
    const onlySource = await insert({ tags: ["ux"] });
    await insert({ tags: ["research"] });
    await runScheduled();

    await expect(start("merge", "ux", "UX")).rejects.toThrow(
      "Choose a different tag to merge into"
    );
    await start("merge", "ux", "research");
    await runScheduled();
    expect((await card(hasBoth))?.tags).toEqual(["Research"]);
    expect((await card(onlySource))?.tags).toEqual(["research"]);
  });

  test("merge keeps one target when the user and AI tags each have one", async () => {
    const { insert, card, start, runScheduled } = await setup();
    const id = await insert({ tags: ["draft", "keep"], aiTags: ["Final"] });
    const reverse = await insert({ tags: ["final"], aiTags: ["draft"] });
    await runScheduled();
    await start("merge", "draft", "final");
    await runScheduled();
    expect((await card(id))?.tags).toEqual(["keep"]);
    expect((await card(id))?.aiTags).toEqual(["Final"]);
    expect((await card(reverse))?.tags).toEqual(["final"]);
    expect((await card(reverse))?.aiTags).toBeUndefined();
  });

  test("a card the tag index had not caught up with is still changed", async () => {
    const { t, insert, card, start, runScheduled } = await setup();
    await insert({ tags: ["draft"] });
    await runScheduled();
    const late = await t.run((ctx) =>
      ctx.db.insert("cards", {
        userId: "owner",
        type: "text",
        content: "late",
        tags: ["draft"],
        createdAt: 1,
        savedAt: 1,
        updatedAt: 1,
      })
    );
    const operation = await start("rename", "draft", "final");
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
    expect((await card(late))?.tags).toEqual(["draft"]);
    await t.run((ctx) => onCardChanged(ctx, late));
    await runScheduled();
    expect((await card(late))?.tags).toEqual(["final"]);
    const done = await t.run((ctx) =>
      ctx.db.get("tagOperations", operation._id)
    );
    expect(done).toMatchObject({ status: "completed", changed: 2 });
  });

  test("waits for the user's tag syncs before completing", async () => {
    const { t, insert, card, start, runScheduled } = await setup();
    const first = await insert({ tags: ["draft"] });
    await runScheduled();
    const late = await t.run((ctx) =>
      ctx.db.insert("cards", {
        userId: "owner",
        type: "text",
        content: "late",
        tags: ["draft"],
        createdAt: 1,
        savedAt: 1,
        updatedAt: 1,
      })
    );
    const pendingSync = await t.run((ctx) =>
      ctx.db.insert("cardSearchTagSyncStates", {
        cardId: late,
        phase: "tags",
        generation: 1,
        offset: 0,
        pending: true,
        tagGeneration: 1,
        userId: "owner",
      })
    );
    const operation = await start("rename", "draft", "final");
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
    expect((await card(first))?.tags).toEqual(["final"]);
    vi.advanceTimersByTime(TAG_OPERATION_PASS_DELAY_MS + 1);
    await t.finishInProgressScheduledFunctions();
    expect(
      (await t.run((ctx) => ctx.db.get("tagOperations", operation._id)))?.status
    ).toBe("running");
    await t.run(async (ctx) => {
      await ctx.db.delete("cardSearchTagSyncStates", pendingSync);
      await onCardChanged(ctx, late);
    });
    await runScheduled();
    expect((await card(late))?.tags).toEqual(["final"]);
  });

  test("another user's pending tag syncs do not hold the change up", async () => {
    const { t, insert, start, runScheduled } = await setup();
    await insert({ tags: ["draft"] });
    const theirs = await insert({ tags: ["x"] }, "stranger");
    await runScheduled();
    await t.run((ctx) =>
      ctx.db.insert("cardSearchTagSyncStates", {
        cardId: theirs,
        phase: "tags",
        generation: 1,
        offset: 0,
        pending: true,
        tagGeneration: 1,
        userId: "stranger",
      })
    );
    const operation = await start("rename", "draft", "final");
    await runScheduled();
    const done = await t.run((ctx) =>
      ctx.db.get("tagOperations", operation._id)
    );
    expect(done).toMatchObject({ status: "completed" });
    expect(done?.syncWaits ?? 0).toBeLessThan(TAG_OPERATION_MAX_SYNC_WAITS);
  });

  test("a card restored from Trash behind the cursor is still changed", async () => {
    const { t, insert, card, start, runScheduled } = await setup();
    for (let index = 0; index < TAG_OPERATION_BATCH_SIZE + 5; index += 1) {
      await insert({ tags: ["draft"], createdAt: 2000 + index });
    }
    const trashed = await insert({
      tags: ["draft"],
      isDeleted: true,
      deletedAt: 1000,
      createdAt: 1000,
    });
    await runScheduled();
    await start("rename", "draft", "final");
    vi.advanceTimersByTime(1);
    await t.finishInProgressScheduledFunctions();
    await t.run((ctx) =>
      patchCard(ctx, trashed, {
        isDeleted: undefined,
        deletedAt: undefined,
      })
    );
    await runScheduled();
    expect((await card(trashed))?.tags).toEqual(["final"]);
  });

  test("delete removes the tag from user and AI tags", async () => {
    const { insert, card, start, runScheduled } = await setup();
    const id = await insert({ tags: ["Old", "keep"], aiTags: ["old"] });
    const onlyTag = await insert({ tags: ["old"] });
    await runScheduled();
    await start("delete", "old");
    await runScheduled();
    expect((await card(id))?.tags).toEqual(["keep"]);
    expect((await card(id))?.aiTags).toBeUndefined();
    expect((await card(onlyTag))?.tags).toBeUndefined();
  });

  test("folders follow a renamed, merged or deleted tag", async () => {
    const { t, insert, start, runScheduled } = await setup();
    await insert({ tags: ["proj", "urgent", "later"] });
    await runScheduled();
    const folder = (userId: string, fields: Partial<Doc<"folders">>) =>
      t.run((ctx) =>
        ctx.db.insert("folders", {
          userId,
          name: "Folder",
          nameKey: "folder",
          kind: "manual",
          activeCardCount: 0,
          createdAt: 1000,
          updatedAt: 1000,
          ...fields,
        })
      );
    const work = await folder("owner", {
      autoTags: ["Proj", "urgent"],
      autoFileQuery: "tag:PROJ type:link",
      hasRules: true,
    });
    const smart = await folder("owner", {
      kind: "smart",
      query: "(tag:proj OR tag:other) -tag:projector",
    });
    const triage = await folder("owner", {
      autoTags: ["later"],
      hasRules: true,
    });
    const strangers = await folder("stranger", {
      autoTags: ["proj"],
      hasRules: true,
    });
    const read = (id: Id<"folders">) => t.run((ctx) => ctx.db.get(id));

    await start("rename", "proj", "project");
    await runScheduled();
    expect((await read(work))?.autoTags).toEqual(["project", "urgent"]);
    expect((await read(work))?.autoFileQuery).toBe("tag:project type:link");
    expect((await read(smart))?.query).toBe(
      "(tag:project OR tag:other) -tag:projector"
    );
    expect((await read(strangers))?.autoTags).toEqual(["proj"]);

    await start("merge", "urgent", "project");
    await runScheduled();
    expect((await read(work))?.autoTags).toEqual(["project"]);

    await start("delete", "later");
    await runScheduled();
    const cleared = await read(triage);
    expect(cleared?.autoTags).toBeUndefined();
    expect(cleared?.hasRules).toBeUndefined();
  });

  test("renaming onto an existing tag suggests a merge; a case-only rename is allowed", async () => {
    const { insert, card, start, runScheduled } = await setup();
    const id = await insert({ tags: ["design", "Web"] });
    await runScheduled();
    await expect(start("rename", "design", "WEB")).rejects.toThrow(
      "TAG_EXISTS"
    );
    await start("rename", "design", "Design");
    await runScheduled();
    expect((await card(id))?.tags).toEqual(["Design", "Web"]);
  });

  test("changes a tag whose lowercase key is longer than its name", async () => {
    const { insert, card, start, runScheduled } = await setup();
    const name = "İ".repeat(64);
    const id = await insert({ tags: [name] });
    await runScheduled();
    await start("rename", name.toLowerCase(), "turkish");
    await runScheduled();
    expect((await card(id))?.tags).toEqual(["turkish"]);
  });

  test("refuses missing tags and bad names", async () => {
    const { insert, start, runScheduled } = await setup();
    await insert({ tags: ["real"] });
    await runScheduled();
    await expect(start("delete", "ghost")).rejects.toThrow("Tag not found");
    await expect(start("rename", "real", "   ")).rejects.toThrow(
      "Name the tag"
    );
    await expect(start("rename", "real", "x".repeat(65))).rejects.toThrow(
      "Tags can be at most 64 characters"
    );
  });

  test("one operation runs at a time per user; a stalled one is replaced", async () => {
    const { t, stranger, insert, start, runScheduled } = await setup();
    await insert({ tags: ["a", "b"] });
    await insert({ tags: ["mine"] }, "stranger");
    await runScheduled();

    const first = await start("rename", "a", "alpha");
    await expect(start("delete", "b")).rejects.toThrow(
      "Another tag change is still running"
    );
    await start("delete", "mine", undefined, stranger);

    await t.run((ctx) =>
      ctx.db.patch("tagOperations", first._id, {
        updatedAt: Date.now() - TAG_OPERATION_STALL_MS - 1,
      })
    );
    const second = await start("delete", "b");
    expect(second.status).toBe("running");
    const stalled = await t.run((ctx) =>
      ctx.db.get("tagOperations", first._id)
    );
    expect(stalled?.status).toBe("failed");
  });

  test("edits made while the operation runs are kept", async () => {
    const { t, insert, card, start, runScheduled } = await setup();
    const id = await insert({ tags: ["draft"], notes: "before" });
    await runScheduled();
    await start("rename", "draft", "final");
    await t.run((ctx) =>
      ctx.db.patch("cards", id, {
        notes: "after",
        tags: ["draft", "added-later"],
      })
    );
    await runScheduled();
    const updated = await card(id);
    expect(updated?.notes).toBe("after");
    expect(updated?.tags).toEqual(["final", "added-later"]);
  });

  test("stands down while the account is being deleted", async () => {
    const { t, insert, card, start, runScheduled } = await setup();
    const id = await insert({ tags: ["keep-me"] });
    await runScheduled();
    const operation = await start("delete", "keep-me");
    await t.run((ctx) =>
      ctx.db.insert("accountDeletionStates", {
        userId: "owner",
        startedAt: Date.now(),
      })
    );
    await t.mutation(internal.tag.tagOperations.runTagOperationBatch, {
      operationId: operation._id,
    });
    expect((await card(id))?.tags).toEqual(["keep-me"]);
    await t.run(async (ctx) => {
      await ctx.db.patch("tagOperations", operation._id, {
        status: "completed",
      });
    });
    await expect(start("delete", "keep-me")).rejects.toThrow();
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("tagSummaryRefreshes").collect()) {
        await ctx.db.delete("tagSummaryRefreshes", row._id);
      }
      await markTagSummaryDirty(ctx, "owner");
    });
    expect(
      await t.run((ctx) => ctx.db.query("tagSummaryRefreshes").collect())
    ).toEqual([]);
  });

  test("another user's operation reads as missing", async () => {
    const { owner, stranger, insert, start, runScheduled } = await setup();
    await insert({ tags: ["secret"] });
    await runScheduled();
    const operation = await start("delete", "secret");
    expect(
      await stranger.query(api.tags.getTagOperation, {
        operationId: operation._id,
      })
    ).toBeNull();
    expect(
      await owner.query(api.tags.getTagOperation, { operationId: "nope" })
    ).toBeNull();
  });
});

describe("tag summary snapshot", () => {
  test("counts tags on cards outside Trash and Archive, most-used first", async () => {
    const { owner, insert, summary, runScheduled } = await setup();
    expect(await summary()).toBeNull();
    await owner.mutation(api.tags.requestTagSummary, {});
    await runScheduled();
    expect(await summary()).toMatchObject({ items: [], isComplete: true });

    await insert({ tags: ["Design", "web"] });
    await insert({ tags: ["design"], aiTags: ["UI"] });
    await insert({ tags: ["design"], isDeleted: true, deletedAt: 1000 });
    await insert({ tags: ["archived-only"], isArchived: true });
    await runScheduled();

    expect((await summary())?.items).toEqual([
      { name: "design", count: 2 },
      { name: "ui", count: 1 },
      { name: "web", count: 1 },
    ]);
  });

  test("a tag reads in the casing it was last typed in; AI tags never change it", async () => {
    const { t, insert, summary, runScheduled } = await setup();
    await t.run((ctx) =>
      ctx.db.insert("tagCountStates", { key: "global", readyAt: 1 })
    );
    const patch = (cardId: Id<"cards">, value: Partial<Doc<"cards">>) =>
      t.run((ctx) =>
        patchCard(ctx, cardId, {
          ...value,
          updatedAt: Date.now(),
        })
      );
    const item = async (name: string) =>
      (await summary())?.items.find(
        (entry: { name: string }) => entry.name === name
      );

    const a = await insert({ tags: ["Design Systems"], aiTags: ["web"] });
    await insert({ aiTags: ["design systems", "WEB"] });
    await runScheduled();
    expect(await item("design systems")).toEqual({
      name: "design systems",
      count: 2,
      label: "Design Systems",
    });
    // A tag only Teak suggested keeps its key.
    expect(await item("web")).toEqual({ name: "web", count: 2 });

    // An edit that keeps the casing leaves it; a new casing replaces it.
    await patch(a, { notes: "edited" });
    await runScheduled();
    expect((await item("design systems"))?.label).toBe("Design Systems");
    await patch(a, { tags: ["DESIGN systems"] });
    await runScheduled();
    expect((await item("design systems"))?.label).toBe("DESIGN systems");

    // A re-case keeps the card's tag rows; a later edit that changes its tag
    // set still passes on the casing the card now has.
    await patch(a, { tags: ["design systems"] });
    await runScheduled();
    expect((await item("design systems"))?.label).toBeUndefined();
    // The row still holds "Design Systems" from before the re-cases.
    await patch(a, { tags: ["Design Systems", "new"] });
    await runScheduled();
    expect((await item("design systems"))?.label).toBe("Design Systems");
    await patch(a, { tags: ["DESIGN systems"] });
    await runScheduled();

    // Typed in lowercase on a card saved now, it reads as its key again.
    await insert({
      tags: ["design systems"],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    await runScheduled();
    expect(await item("design systems")).toEqual({
      name: "design systems",
      count: 3,
    });

    // The public API lists tags by key, without the casing.
    await patch(a, { tags: ["Design Systems"] });
    await runScheduled();
    expect((await item("design systems"))?.label).toBe("Design Systems");
    const settled = await t.run((ctx) => readSettledTagSummary(ctx, "owner"));
    expect(settled).toContainEqual({ name: "design systems", count: 3 });
  });

  test("a re-case holds through a tag sync still queued, and in a full recount", async () => {
    const { t, insert, summary, runScheduled } = await setup();
    const patch = (cardId: Id<"cards">, value: Partial<Doc<"cards">>) =>
      t.run((ctx) =>
        patchCard(ctx, cardId, {
          ...value,
          updatedAt: Date.now(),
        })
      );
    const label = async () =>
      (await summary())?.items.find(
        (entry: { name: string }) => entry.name === "design systems"
      )?.label;

    const a = await insert({ tags: ["Design Systems"] });
    await runScheduled();
    // An edit queues a tag sync; a re-case lands before that sync runs.
    await patch(a, { tags: ["Design Systems", "queued"] });
    await patch(a, { tags: ["DESIGN SYSTEMS", "queued"] });
    await runScheduled();
    // Before tag counts are ready, the summary recounts the tag rows.
    expect(await label()).toBe("DESIGN SYSTEMS");

    // A re-case alone: the rows and the counts both take it.
    await patch(a, { tags: ["Design systems", "queued"] });
    await runScheduled();
    expect(await label()).toBe("Design systems");
    await t.run(async (ctx) => {
      await ctx.db.insert("tagCountStates", { key: "global", readyAt: 1 });
      await markTagSummaryDirty(ctx, "owner", 0);
    });
    await runScheduled();
    expect(await label()).toBe("Design systems");
  });

  test("across cards, the casing edited last wins even if its sync runs first", async () => {
    const { t, insert, summary, runScheduled } = await setup();
    await t.run((ctx) =>
      ctx.db.insert("tagCountStates", { key: "global", readyAt: 1 })
    );
    const a = await insert({ tags: ["design"] });
    const b = await insert({ tags: ["design"] });
    await runScheduled();
    // B's edit queues a tag sync; A is re-cased later, before B's sync runs.
    await t.run((ctx) =>
      patchCard(ctx, b, {
        tags: ["Design", "queued"],
        updatedAt: 2000,
      })
    );
    await t.run((ctx) =>
      patchCard(ctx, a, { tags: ["DESIGN"], updatedAt: 3000 })
    );
    await runScheduled();
    expect(
      (await summary())?.items.find(
        (entry: { name: string }) => entry.name === "design"
      )?.label
    ).toBe("DESIGN");
  });

  test("a newer edit to the casing a tag already shows still beats an older queued one", async () => {
    const { t, insert, summary, runScheduled } = await setup();
    await t.run((ctx) =>
      ctx.db.insert("tagCountStates", { key: "global", readyAt: 1 })
    );
    const b = await insert({ tags: ["design"] });
    const c = await insert({ tags: ["design"] });
    // Saved last, so the tag reads "DESIGN" (edited at 1000).
    await insert({ tags: ["DESIGN"] });
    await runScheduled();
    expect(
      (await summary())?.items.find(
        (entry: { name: string }) => entry.name === "design"
      )?.label
    ).toBe("DESIGN");
    await t.run((ctx) =>
      patchCard(ctx, b, {
        tags: ["Design", "queued"],
        updatedAt: 2000,
      })
    );
    await t.run((ctx) =>
      patchCard(ctx, c, { tags: ["DESIGN"], updatedAt: 3000 })
    );
    // C's casing is folded before B's queued sync runs.
    await t.mutation(internal.tag.tagSummary.foldTagCountDeltas, {
      userId: "owner",
    });
    await runScheduled();
    expect(
      (await summary())?.items.find(
        (entry: { name: string }) => entry.name === "design"
      )?.label
    ).toBe("DESIGN");
  });

  test("accepting a suggested tag while its sync is queued keeps the typed casing", async () => {
    const { t, summary, runScheduled } = await setup();
    const cardId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("cards", {
        userId: "owner",
        type: "text",
        content: "suggested",
        aiTags: ["design systems"],
        createdAt: 1000,
        savedAt: 1000,
        updatedAt: 1000,
      });
      // The tag sync is queued, not run.
      await onCardChanged(ctx, id);
      return id;
    });
    // The suggestion is kept, in the casing the person chose, before it runs.
    await t.run((ctx) =>
      patchCard(ctx, cardId, {
        tags: ["Design Systems"],
        updatedAt: 2000,
      })
    );
    await runScheduled();
    expect(
      (await summary())?.items.find(
        (entry: { name: string }) => entry.name === "design systems"
      )?.label
    ).toBe("Design Systems");
  });

  test("a full recount names a tag by its latest casing, not by row order", async () => {
    const { t, insert, summary, runScheduled } = await setup();
    // Counts aren't marked ready, so the summary recounts the tag rows.
    const older = await insert({ tags: ["Design"], createdAt: 1000 });
    await insert({ tags: ["design"], createdAt: 2000 });
    await runScheduled();
    await t.run((ctx) =>
      patchCard(ctx, older, { tags: ["DESIGN"], updatedAt: 3000 })
    );
    await runScheduled();
    expect(
      (await summary())?.items.find(
        (entry: { name: string }) => entry.name === "design"
      )?.label
    ).toBe("DESIGN");
  });

  test("a re-case refreshes Tags for a tag row written before counting", async () => {
    const { t, insert, summary, runScheduled } = await setup();
    const a = await insert({ tags: ["Design"] });
    await runScheduled();
    // A row from before tag counting: no isCounted, so the full recount
    // (used until counts are ready) is what reads it.
    await t.run(async (ctx) => {
      const rows = await ctx.db
        .query("cardSearchTags")
        .withIndex("by_cardId_and_tag", (q) => q.eq("cardId", a))
        .collect();
      for (const row of rows) {
        await ctx.db.patch("cardSearchTags", row._id, {
          isCounted: undefined,
        });
      }
    });
    await t.run((ctx) =>
      patchCard(ctx, a, { tags: ["DESIGN"], updatedAt: 2000 })
    );
    await runScheduled();
    expect(
      (await summary())?.items.find(
        (entry: { name: string }) => entry.name === "design"
      )?.label
    ).toBe("DESIGN");
  });

  test("a re-case that also reorders a card's tags mid-sync still syncs every tag", async () => {
    const { t, runScheduled } = await setup();
    const tags = Array.from(
      { length: CARD_SEARCH_TAG_SYNC_BATCH_SIZE + 8 },
      (_, index) => `tag-${index}`
    );
    const cardId = await t.run(async (ctx) => {
      const id = await ctx.db.insert("cards", {
        userId: "owner",
        type: "text",
        content: "many tags",
        tags,
        createdAt: 1000,
        savedAt: 1000,
        updatedAt: 1000,
      });
      await onCardChanged(ctx, id);
      // One batch runs: the first 32 tags have rows, the last 8 don't yet.
      await syncCardSearchTagsBatchHandler(ctx, id, "owner");
      return id;
    });
    // Reversed, with one tag re-cased, before the rest of the sync runs.
    const reversed = [...tags]
      .reverse()
      .map((tag) => (tag === "tag-0" ? "TAG-0" : tag));
    await t.run((ctx) =>
      patchCard(ctx, cardId, { tags: reversed, updatedAt: 2000 })
    );
    await runScheduled();
    const rows = await t.run((ctx) =>
      ctx.db
        .query("cardSearchTags")
        .withIndex("by_cardId_and_tag", (q) => q.eq("cardId", cardId))
        .collect()
    );
    expect(rows.map((row) => row.tag).sort()).toEqual([...tags].sort());
    expect(rows.find((row) => row.tag === "tag-0")?.label).toBe("TAG-0");
  });

  test("a burst of tag changes schedules one recompute", async () => {
    const { t, insert } = await setup();
    for (let index = 0; index < 5; index += 1) {
      await insert({ tags: [`tag-${index}`] });
    }
    await t.finishInProgressScheduledFunctions();
    for (let round = 0; round < 10; round += 1) {
      vi.advanceTimersByTime(1);
      await t.finishInProgressScheduledFunctions();
    }
    const scheduled = await t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect()
    );
    const recomputes = scheduled.filter((job) =>
      job.name.includes("recomputeTagSummary")
    );
    expect(recomputes).toHaveLength(1);
    const refreshes = await t.run((ctx) =>
      ctx.db.query("tagSummaryRefreshes").collect()
    );
    expect(refreshes).toHaveLength(1);
  });

  test("asking for counts now moves a pending recompute sooner", async () => {
    const { t } = await setup();
    const dueAt = () =>
      t.run(async (ctx) => {
        const rows = await ctx.db.query("tagSummaryRefreshes").collect();
        return rows.map((row) => row.dueAt);
      });
    await t.run((ctx) => markTagSummaryDirty(ctx, "owner"));
    const [later] = await dueAt();
    await t.run((ctx) => markTagSummaryDirty(ctx, "owner", 0));
    const [sooner] = await dueAt();
    expect(sooner).toBeLessThan(later ?? 0);
    expect(sooner).toBeLessThanOrEqual(Date.now());
    await t.run((ctx) => markTagSummaryDirty(ctx, "owner"));
    expect(await dueAt()).toEqual([sooner]);
  });

  test("only changes that can move the counts schedule a recompute", async () => {
    const { t, insert, runScheduled } = await setup();
    const id = await insert({ tags: ["design"], notes: "before" });
    await runScheduled();
    const refreshes = () =>
      t.run((ctx) => ctx.db.query("tagSummaryRefreshes").collect());
    const patch = (value: Partial<Doc<"cards">>) =>
      t.run((ctx) => patchCard(ctx, id, { ...value, updatedAt: Date.now() }));
    const settle = async () => {
      for (let round = 0; round < 10; round += 1) {
        vi.advanceTimersByTime(1);
        await t.finishInProgressScheduledFunctions();
      }
    };
    expect(await refreshes()).toHaveLength(0);

    await patch({ isFavorited: true });
    await patch({ notes: "after" });
    await settle();
    expect(await refreshes()).toHaveLength(0);

    await patch({ tags: ["design", "web"] });
    await settle();
    expect(await refreshes()).toHaveLength(1);
    await runScheduled();
    await patch({ isArchived: true });
    await settle();
    expect(await refreshes()).toHaveLength(1);
  });

  test("counts kept as cards change match a full recount", async () => {
    const { t, insert, summary, runScheduled } = await setup();
    await t.run((ctx) =>
      ctx.db.insert("tagCountStates", { key: "global", readyAt: 1 })
    );
    const patch = (cardId: Id<"cards">, value: Partial<Doc<"cards">>) =>
      t.run((ctx) =>
        patchCard(ctx, cardId, {
          ...value,
          updatedAt: Date.now(),
        })
      );
    const a = await insert({ tags: ["Design", "web"] });
    const b = await insert({ tags: ["design"], aiTags: ["UI", "web"] });
    const c = await insert({ tags: ["design", "ideas"], isArchived: true });
    const d = await insert({ tags: ["ideas"], isDeleted: true, deletedAt: 1 });
    const e = await insert({ tags: ["gone", "web"] });
    await runScheduled();

    await patch(a, { isFavorited: true });
    await patch(a, { isArchived: true });
    await patch(c, { isArchived: undefined });
    await patch(b, { isDeleted: true, deletedAt: 2 });
    await patch(d, { isDeleted: undefined, deletedAt: undefined });
    await patch(c, { tags: ["IDEAS", "reading"] });
    await patch(b, { aiTags: ["ui"] });
    await patch(a, { isArchived: undefined, tags: ["design"] });
    await t.run(async (ctx) => {
      const card = await ctx.db.get("cards", e);
      await ctx.db.delete("cards", e);
      await onCardChanged(ctx, e, "owner", card ?? undefined);
    });
    await runScheduled();

    const expected = [
      { name: "ideas", count: 2 },
      { name: "design", count: 1 },
      { name: "reading", count: 1 },
    ];
    expect(await summary()).toMatchObject({
      items: expected,
      isComplete: true,
    });
    expect(
      await t.run(async (ctx) =>
        (await ctx.db.query("userTagCounts").collect())
          .filter((row) => row.count !== 0)
          .map(({ tag, count }) => ({ name: tag, count }))
          .sort((left, right) => left.name.localeCompare(right.name))
      )
    ).toEqual([...expected].sort((l, r) => l.name.localeCompare(r.name)));

    await t.run(async (ctx) => {
      for (const row of await ctx.db.query("tagCountStates").collect()) {
        await ctx.db.delete("tagCountStates", row._id);
      }
      await markTagSummaryDirty(ctx, "owner", 0);
    });
    await runScheduled();
    // The recount gives the same counts, and the same casing ("IDEAS").
    expect((await summary())?.items).toMatchObject(expected);
    expect((await summary())?.items[0]?.label).toBe("IDEAS");
  });

  test("the backfill counts tag rows written before counting, then serves summaries", async () => {
    const { t, summary } = await setup();
    await t.run(async (ctx) => {
      const rows = [
        { tag: "alpha" },
        { tag: "alpha" },
        { tag: "beta" },
        { tag: "beta", isArchived: true as const },
        { tag: "gamma", isDeleted: true },
      ];
      for (const [index, row] of rows.entries()) {
        const cardId = await ctx.db.insert("cards", {
          userId: "owner",
          type: "text",
          content: `card ${index}`,
          createdAt: 1000,
          savedAt: 1000,
          updatedAt: 1000,
          tags: [row.tag],
        });
        await ctx.db.insert("cardSearchTags", {
          cardId,
          userId: "owner",
          type: "text",
          cardCreatedAt: 1000,
          sourceUpdatedAt: 1000,
          syncGeneration: 1,
          ...row,
        });
      }
    });
    const run = (dryRun: boolean) =>
      t.mutation(internal.migration.backfillTagCounts.backfillTagCounts, {
        dryRun,
        once: true,
      });
    expect((await run(true)).totals.rowsToUpdate).toBe(3);
    expect(
      await t.run((ctx) => ctx.db.query("tagCountStates").collect())
    ).toEqual([]);
    expect((await run(false)).totals.rowsToUpdate).toBe(3);
    expect((await run(false)).totals.rowsToUpdate).toBe(0);
    expect(
      await t.run(async (ctx) => {
        await ctx.db.insert("tagSummaryRefreshes", {
          userId: "owner",
          dueAt: 0,
        });
        return (await ctx.db.query("userTagCounts").collect()).map(
          ({ tag, count }) => [tag, count]
        );
      })
    ).toEqual([
      ["alpha", 2],
      ["beta", 1],
    ]);
    await t.action(internal.tag.tagSummary.recomputeTagSummary, {
      userId: "owner",
    });
    expect((await summary())?.items).toEqual([
      { name: "alpha", count: 2 },
      { name: "beta", count: 1 },
    ]);
  });

  test("pages through more rows than one page reads, including a tag split across pages", async () => {
    const { t, owner, summary } = await setup();
    const big = TAG_SUMMARY_PAGE_ROWS + 50;
    await t.run(async (ctx) => {
      for (let index = 0; index < big; index += 1) {
        const cardId = await ctx.db.insert("cards", {
          userId: "owner",
          type: "text",
          content: `card ${index}`,
          createdAt: 5000,
          savedAt: 5000,
          updatedAt: 5000,
          tags: ["big"],
        });
        await ctx.db.insert("cardSearchTags", {
          cardId,
          userId: "owner",
          tag: "big",
          type: "text",
          cardCreatedAt: 5000,
          sourceUpdatedAt: 5000,
          syncGeneration: 1,
        });
        if (index < 3) {
          await ctx.db.insert("cardSearchTags", {
            cardId,
            userId: "owner",
            tag: "small",
            type: "text",
            cardCreatedAt: 5000,
            sourceUpdatedAt: 5000,
            syncGeneration: 1,
          });
        }
      }
      await ctx.db.insert("tagSummaryRefreshes", { userId: "owner", dueAt: 0 });
    });
    await t.action(internal.tag.tagSummary.recomputeTagSummary, {
      userId: "owner",
    });
    expect(await summary()).toMatchObject({
      items: [
        { name: "big", count: big },
        { name: "small", count: 3 },
      ],
      isComplete: true,
    });
    await t.run(async (ctx) => {
      const row = await ctx.db.query("userTagSummaries").first();
      if (row) {
        await ctx.db.patch("userTagSummaries", row._id, { items: [] });
      }
    });
    await t.action(internal.tag.tagSummary.recomputeTagSummary, {
      userId: "owner",
    });
    expect((await owner.query(api.tags.listTagSummary, {}))?.items).toEqual([]);
  }, 30_000);
});

describe("overlapping recomputes", () => {
  test("a recompute that started earlier never replaces newer counts", async () => {
    const { t, summary } = await setup();
    const write = (claimedAt: number, name: string) =>
      t.mutation(internal.tag.tagSummary.writeTagSummary, {
        userId: "owner",
        items: [{ name, count: 1 }],
        isComplete: true,
        claimedAt,
      });
    await write(2000, "newer");
    await write(1000, "older");
    expect((await summary())?.items).toEqual([{ name: "newer", count: 1 }]);
    await write(3000, "newest");
    expect((await summary())?.items).toEqual([{ name: "newest", count: 1 }]);
  });
});

describe("GET /v1/tags summary", () => {
  test("a settled summary answers with the live count's items, and a pending refresh or incomplete summary does not", async () => {
    const { t, insert, runScheduled } = await setup();
    const fresh = () => t.run((ctx) => readSettledTagSummary(ctx, "owner"));
    await insert({ tags: ["Design", "web"] });
    await insert({ tags: ["design"], aiTags: ["UI"] });
    await insert({ tags: ["design"], isDeleted: true, deletedAt: 1000 });
    await insert({ tags: ["archived-only"], isArchived: true });
    await runScheduled();

    const live = await t.run((ctx) => countTagsLive(ctx, "owner"));
    expect(live.isComplete).toBe(true);
    expect(await fresh()).toEqual(live.items);

    await insert({ tags: ["new-tag"] });
    await runScheduled();
    expect(await fresh()).toContainEqual({
      name: "new-tag",
      count: 1,
    });

    await t.run((ctx) => markTagSummaryDirty(ctx, "owner"));
    expect(await fresh()).toBeNull();
    await runScheduled();
    expect(await fresh()).not.toBeNull();

    await t.run(async (ctx) => {
      const row = await ctx.db.query("userTagSummaries").first();
      if (row) {
        await ctx.db.patch("userTagSummaries", row._id, {
          isComplete: false,
        });
      }
    });
    expect(await fresh()).toBeNull();
  });
});

describe("tag listings with many small tags", () => {
  test("the snapshot counts every tag and the live listing stops at its bound, without failing", async () => {
    const { t, summary } = await setup();
    const distinct = 1200;
    await t.run(async (ctx) => {
      for (let index = 0; index < distinct; index += 1) {
        const tag = `topic-${String(index).padStart(4, "0")}`;
        const cardId = await ctx.db.insert("cards", {
          userId: "owner",
          type: "text",
          content: tag,
          createdAt: 1000 + index,
          savedAt: 1000 + index,
          updatedAt: 1000,
          tags: [tag],
        });
        await ctx.db.insert("cardSearchTags", {
          cardId,
          userId: "owner",
          tag,
          type: "text",
          cardCreatedAt: 1000 + index,
          sourceUpdatedAt: 1000,
          syncGeneration: 1,
        });
      }
      await ctx.db.insert("tagSummaryRefreshes", { userId: "owner", dueAt: 0 });
    });
    // Before any snapshot, the listing is the bounded live count and asks
    // for one.
    expect(
      await t.query(internal.tag.tagListing.listTagsForUser, {
        userId: "owner",
      })
    ).toMatchObject({ isComplete: false, requestSummary: true });
    await t.action(internal.tag.tagSummary.recomputeTagSummary, {
      userId: "owner",
    });
    const snapshot = await summary();
    expect(snapshot?.items).toHaveLength(distinct);
    expect(snapshot?.isComplete).toBe(true);

    const live = await t.run((ctx) => countTagsLive(ctx, "owner"));
    expect(live.items).toHaveLength(500);
    expect(live.isComplete).toBe(false);
    // Too many to count live: GET /v1/tags answers from the snapshot.
    expect(
      await t.query(internal.tag.tagListing.listTagsForUser, {
        userId: "owner",
      })
    ).toMatchObject({ isComplete: true, requestSummary: false });
  }, 30_000);

  test("one snapshot page counts a page of rows, however many small tags they hold", async () => {
    const { t } = await setup();
    const distinct = 1200;
    await t.run(async (ctx) => {
      for (let index = 0; index < distinct; index += 1) {
        const tag = `idea-${String(index).padStart(4, "0")}`;
        const cardId = await ctx.db.insert("cards", {
          userId: "owner",
          type: "text",
          content: tag,
          createdAt: 1000,
          savedAt: 1000,
          updatedAt: 1000,
          tags: [tag],
        });
        await ctx.db.insert("cardSearchTags", {
          cardId,
          userId: "owner",
          tag,
          type: "text",
          cardCreatedAt: 1000,
          sourceUpdatedAt: 1000,
          syncGeneration: 1,
        });
      }
    });

    const page = await t.query(internal.tag.tagSummary.countTagSummaryPage, {
      userId: "owner",
      cursor: null,
    });

    expect(page.counts).toHaveLength(distinct);
    expect(
      page.counts.every(({ count }: { count: number }) => count === 1)
    ).toBe(true);
    expect(page.continueCursor).toBeNull();
  }, 30_000);
});

describe("library tag filter", () => {
  test("lists a tag's cards in each view, combined with search, types and folders", async () => {
    const { t, owner, insert, runScheduled } = await setup();
    await insert({ content: "alpha note", tags: ["Design"], createdAt: 1 });
    await insert({
      content: "beta link",
      type: "link",
      aiTags: ["design"],
      createdAt: 2,
    });
    await insert({ content: "gamma", tags: ["other"], createdAt: 3 });
    await insert({
      content: "starred quote",
      type: "quote",
      tags: ["design"],
      isFavorited: true,
      createdAt: 3.5,
    });
    await insert({
      content: "archived design",
      tags: ["design"],
      isArchived: true,
      createdAt: 4,
    });
    await insert({
      content: "trashed design",
      tags: ["DESIGN"],
      isDeleted: true,
      deletedAt: 5,
      createdAt: 5,
    });
    await insert({
      content: "trashed starred link",
      type: "link",
      tags: ["design"],
      isFavorited: true,
      isDeleted: true,
      deletedAt: 6,
      createdAt: 6,
    });
    await runScheduled();

    const grid = async (args: Record<string, unknown>) =>
      (
        await owner.query(api.cards.searchCardsPaginated, {
          paginationOpts: { numItems: 50, cursor: null },
          ...args,
        })
      ).page.map((card: { content: string }) => card.content);

    expect(await grid({ tag: " Design " })).toEqual([
      "starred quote",
      "beta link",
      "alpha note",
    ]);
    expect(await grid({ tag: "design", sort: "oldest" })).toEqual([
      "alpha note",
      "beta link",
      "starred quote",
    ]);
    expect(await grid({ tag: "design", showArchivedOnly: true })).toEqual([
      "archived design",
    ]);
    expect(await grid({ tag: "design", showTrashOnly: true })).toEqual([
      "trashed starred link",
      "trashed design",
    ]);
    expect(await grid({ tag: "design", types: ["link"] })).toEqual([
      "beta link",
    ]);
    expect(await grid({ tag: "design", types: ["link", "text"] })).toEqual([
      "beta link",
      "alpha note",
    ]);
    expect(await grid({ tag: "design", favoritesOnly: true })).toEqual([
      "starred quote",
    ]);
    expect(
      await grid({ tag: "design", favoritesOnly: true, types: ["quote"] })
    ).toEqual(["starred quote"]);
    expect(
      await grid({ tag: "design", favoritesOnly: true, types: ["link"] })
    ).toEqual([]);
    expect(
      await grid({ tag: "design", showTrashOnly: true, types: ["text"] })
    ).toEqual(["trashed design"]);
    expect(
      await grid({ tag: "design", showTrashOnly: true, favoritesOnly: true })
    ).toEqual(["trashed starred link"]);
    expect(
      await grid({
        tag: "design",
        showTrashOnly: true,
        favoritesOnly: true,
        types: ["link"],
      })
    ).toEqual(["trashed starred link"]);
    expect(
      await grid({ tag: "design", showTrashOnly: true, types: ["quote"] })
    ).toEqual([]);
    expect(await grid({ tag: "design", searchQuery: "alpha" })).toEqual([
      "alpha note",
    ]);
    await t.run(async (ctx) => {
      const rows = await ctx.db.query("cards").collect();
      for (const row of rows) {
        if (row.content === "alpha note") {
          await ctx.db.patch("cards", row._id, { tags: ["other"] });
        }
        if (row.content === "beta link") {
          await ctx.db.patch("cards", row._id, { isArchived: true });
        }
      }
    });
    expect(await grid({ tag: "design" })).toEqual(["starred quote"]);
    expect(await grid({ tag: "design", showArchivedOnly: true })).toEqual([
      "archived design",
    ]);
    expect(await grid({ tag: "design", searchQuery: "trash" })).toEqual([]);
    expect(await grid({ tag: "missing" })).toEqual([]);
  }, 30_000);
});
