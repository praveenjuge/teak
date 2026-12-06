import { beforeEach, describe, expect, test } from "bun:test";
import { TAG_OPERATION_STALL_MS } from "@teak/convex/shared/tags";
import { callApp, callV1 } from "../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { documents, runTasks, writeApp } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { insertCard, type NewCard } from "./cards/cardWrites";
import { ensureCardUsageShards } from "./cards/usage";
import { runWrite } from "./run";
import { VaultDocs } from "./store";

// Renaming, merging and deleting tags across the library, in a test vault:
// the cards each operation rewrites (user and AI tags, in Trash and Archive
// too), the tag rows, counts and summary they leave, folders that follow the
// tag, the operation's progress through its passes (the second one a vault
// task, 2 s later), and how the app API and `/v1` answer.

let world: Scenario;

beforeEach(async () => {
  world = await scenario();
  await world.put("users", [userDoc()]);
});

/** A card stored as Convex's `insertCard` stores one, with its tag rows. */
const insert = (fields: Partial<NewCard>) =>
  runWrite(
    world.writeStores,
    {
      env: world.env,
      global: world.writeStores.global,
      now: Date.now(),
      teakUserId: TEAK_USER,
    },
    (ctx) => {
      ensureCardUsageShards(ctx, true);
      return insertCard(
        ctx,
        {
          userId: TEAK_USER,
          type: "text",
          content: "card",
          createdAt: 1000,
          updatedAt: 1000,
          ...fields,
        } as NewCard,
        { hasPremium: true }
      );
    }
  );

const start = (
  kind: "rename" | "merge" | "delete",
  from: string,
  to?: string
) =>
  writeApp(world, "tags:startTagOperation", {
    kind,
    from,
    ...(to === undefined ? {} : { to }),
  });

/** Runs the vault tasks due a minute from now: an operation's next pass. */
const nextPass = () => runTasks(world, Date.now() + 60_000);

const card = (id: string) =>
  documents(world, vault.cards).find((row) => row._id === id);

const operation = (id: string) =>
  documents(world, vault.tagOperations).find((row) => row._id === id);

const tagCounts = () =>
  Object.fromEntries(
    documents(world, vault.userTagCounts).map((row) => [row.tag, row.count])
  );

const summary = () => documents(world, vault.userTagSummaries)[0]?.items;

describe("tag operations", () => {
  test("progress is recorded, and the next pass, 2 s later, completes it", async () => {
    const count = 30;
    for (let index = 0; index < count; index += 1) {
      await insert({ tags: ["bulk"], createdAt: 1000 + index });
    }
    await insert({ tags: ["unrelated"] });

    const { body: started } = await start("delete", "BULK");
    expect(started).toMatchObject({ from: "bulk", total: count });
    expect(operation(started._id)).toMatchObject({
      status: "running",
      total: count,
      processed: count,
      changed: count,
      pass: 2,
      passChanged: 0,
    });
    expect(operation(started._id)?.cursor).toBeUndefined();
    expect(documents(world, vault.vaultTasks)).toMatchObject([
      { name: "tags.runTagOperationBatch", args: { operationId: started._id } },
    ]);
    expect(tagCounts()).toEqual({ unrelated: 1 });
    expect(summary()).toEqual([{ name: "unrelated", count: 1 }]);

    await nextPass();
    expect(documents(world, vault.vaultTasks)).toEqual([]);
    const done = await callApp(world, "tags:getTagOperation", {
      operationId: started._id,
    });
    expect(done.body).toMatchObject({
      _id: started._id,
      status: "completed",
      total: count,
      processed: count,
      changed: count,
      completedAt: expect.any(Number),
    });
    expect(
      (await callApp(world, "tags:getLatestTagOperation", {})).body
    ).toMatchObject({ _id: started._id, status: "completed" });
    expect(
      await callV1(world, "getTagOperation", { operationId: started._id })
    ).toMatchObject({
      status: 200,
      body: {
        id: started._id,
        kind: "delete",
        to: null,
        status: "completed",
        error: null,
      },
    });
  });

  test("a merge dedupes, keeping the casing a card already uses for the target", async () => {
    const hasBoth = await insert({ tags: ["UX", "Research", "ux"] });
    const onlySource = await insert({ tags: ["ux"] });
    await insert({ tags: ["research"] });

    expect(await start("merge", "ux", "UX")).toMatchObject({
      status: 400,
      body: {
        code: "INVALID_INPUT",
        error: "Choose a different tag to merge into",
      },
    });
    await start("merge", "ux", "research");
    expect(card(hasBoth)?.tags).toEqual(["Research"]);
    expect(card(onlySource)?.tags).toEqual(["research"]);
    expect(tagCounts()).toEqual({ research: 3 });
  });

  test("a merge keeps one target when the user and AI tags each have one", async () => {
    const id = await insert({ tags: ["draft", "keep"], aiTags: ["Final"] });
    const reverse = await insert({ tags: ["final"], aiTags: ["draft"] });
    await start("merge", "draft", "final");
    expect(card(id)?.tags).toEqual(["keep"]);
    expect(card(id)?.aiTags).toEqual(["Final"]);
    expect(card(reverse)?.tags).toEqual(["final"]);
    expect(card(reverse)?.aiTags).toBeUndefined();
  });

  test("folders follow a renamed, merged or deleted tag", async () => {
    await insert({ tags: ["proj", "urgent", "later"] });
    const folder = (fields: Record<string, unknown>) =>
      doc("folders", {
        userId: TEAK_USER,
        name: "Folder",
        nameKey: "folder",
        kind: "manual",
        createdAt: 1000,
        updatedAt: 1000,
        ...fields,
      });
    const work = folder({
      autoTags: ["Proj", "urgent"],
      autoFileQuery: "tag:PROJ type:link",
      hasRules: true,
    });
    const smart = folder({
      kind: "smart",
      query: "(tag:proj OR tag:other) -tag:projector",
    });
    const triage = folder({ autoTags: ["later"], hasRules: true });
    await world.put("folders", [work, smart, triage]);
    const read = (id: string) =>
      documents(world, vault.folders).find((row) => row._id === id);

    await start("rename", "proj", "project");
    await nextPass();
    expect(read(work._id)).toMatchObject({
      autoTags: ["project", "urgent"],
      autoFileQuery: "tag:project type:link",
    });
    expect(read(work._id)?.updatedAt).toBeGreaterThan(1000);
    expect(read(smart._id)?.query).toBe(
      "(tag:project OR tag:other) -tag:projector"
    );

    await start("merge", "urgent", "project");
    await nextPass();
    expect(read(work._id)?.autoTags).toEqual(["project"]);

    await start("delete", "later");
    await nextPass();
    expect(read(triage._id)?.autoTags).toBeUndefined();
    expect(read(triage._id)?.hasRules).toBeUndefined();
  });

  test("renaming onto an existing tag suggests a merge; a case-only rename relabels", async () => {
    const id = await insert({ tags: ["design", "Web"] });
    expect(await start("rename", "design", "WEB")).toMatchObject({
      status: 409,
      body: {
        code: "TAG_EXISTS",
        error: 'A tag named "WEB" already exists. Merge into it instead.',
      },
    });
    const { body } = await start("rename", "design", "Design");
    expect(card(id)?.tags).toEqual(["Design", "Web"]);
    expect(summary()).toEqual([
      { name: "design", count: 1, label: "Design" },
      { name: "web", count: 1, label: "Web" },
    ]);
    expect(operation(body._id)).toMatchObject({ pass: 2, changed: 1 });
    await nextPass();
    // The second pass finds the rows already in the new casing.
    expect(operation(body._id)).toMatchObject({
      status: "completed",
      processed: 1,
      changed: 1,
    });
  });

  test("refuses missing tags and bad names", async () => {
    await insert({ tags: ["real"] });
    expect(await start("delete", "ghost")).toMatchObject({
      status: 404,
      body: { code: "NOT_FOUND", error: "Tag not found" },
    });
    expect(await start("rename", "real", "   ")).toMatchObject({
      status: 400,
      body: { code: "INVALID_INPUT", error: "Name the tag" },
    });
    expect(
      (await start("rename", "real", "x".repeat(65))).body.error
    ).toContain("64 characters");
    expect(
      (await writeApp(world, "tags:startTagOperation", { kind: "copy" })).status
    ).toBe(400);
    expect(
      await writeApp(
        world,
        "tags:startTagOperation",
        { kind: "delete", from: "real" },
        { teakUserId: null }
      )
    ).toMatchObject({ status: 401, body: { code: "UNAUTHENTICATED" } });
    expect(documents(world, vault.tagOperations)).toEqual([]);
  });

  test("one operation runs at a time; a stalled one is replaced", async () => {
    await insert({ tags: ["a", "b"] });
    const { body: first } = await start("rename", "a", "alpha");
    expect(await start("delete", "b")).toMatchObject({
      status: 409,
      body: {
        code: "TAG_OPERATION_RUNNING",
        error: "Another tag change is still running",
      },
    });
    new VaultDocs(world.writeStores.vault).patch(
      vault.tagOperations,
      first._id,
      { updatedAt: Date.now() - TAG_OPERATION_STALL_MS - 1 }
    );
    const second = await start("delete", "b");
    expect(second.body.status).toBe("running");
    expect(operation(first._id)).toMatchObject({
      status: "failed",
      error: "Stopped before it finished",
      completedAt: expect.any(Number),
    });
  });

  test("waits for the account's pending tag syncs before it completes", async () => {
    const id = await insert({ tags: ["draft"] });
    const docs = new VaultDocs(world.writeStores.vault);
    const pending = docs.insert(vault.cardSearchTagSyncStates, {
      cardId: "k0000000000000000000000000000zzz",
      phase: "tags",
      generation: 1,
      offset: 0,
      pending: true,
      tagGeneration: 1,
      userId: TEAK_USER,
    });
    const { body } = await start("rename", "draft", "final");
    expect(card(id)?.tags).toEqual(["final"]);

    await nextPass();
    expect(operation(body._id)).toMatchObject({
      status: "running",
      pass: 3,
      syncWaits: 1,
    });
    docs.delete(vault.cardSearchTagSyncStates, pending);
    await runTasks(world, Date.now() + 120_000);
    expect(operation(body._id)).toMatchObject({
      status: "completed",
      syncWaits: 1,
    });
  });

  test("stands down while the account is being deleted", async () => {
    const id = await insert({ tags: ["keep-me", "other"] });
    const { body } = await start("rename", "other", "else");
    await world.put("accountDeletionStates", [
      doc("accountDeletionStates", {
        userId: TEAK_USER,
        startedAt: Date.now(),
      }),
    ]);
    await nextPass();
    expect(operation(body._id)).toMatchObject({ status: "running", pass: 2 });
    expect(await start("delete", "keep-me")).toMatchObject({
      status: 409,
      body: { code: "CONFLICT", error: "This account is being deleted" },
    });
    expect(card(id)?.tags).toEqual(["keep-me", "else"]);
  });
});
