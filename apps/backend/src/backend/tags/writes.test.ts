import { TAG_OPERATION_STALL_MS } from "@teak/shared/cards/tags";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { markVaultDeleting } from "../account/facts";
import { insertCard, type NewCard } from "../cards/cardWrites";
import { createCardForUser } from "../cards/createCard";
import { callV1 } from "../test/readCalls";
import {
  doc,
  type Scenario,
  scenario,
  TEAK_USER,
  userDoc,
} from "../test/vaultScenario";
import { asUser, documents, queuedTasks, runTasks } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { vaultWrite } from "../writes/run";
import { VaultDocs } from "../writes/store";
import { listTagSummary, listTags } from "./queries";

let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

const insert = (fields: Partial<NewCard>) =>
  vaultWrite(
    world.writeStores,
    {
      env: world.env,
      global: world.writeStores.global,
      now: Date.now(),
      teakUserId: TEAK_USER,
    },
    (ctx) =>
      insertCard(
        ctx,
        {
          type: "text",
          content: "card",
          createdAt: 1000,
          updatedAt: 1000,
          ...fields,
        } as NewCard,
        { hasPremium: true }
      )
  );

const start = (
  kind: "rename" | "merge" | "delete",
  from: string,
  to?: string
) => {
  if (kind === "delete") {
    return asUser(world, "deleteTag", { body: { tag: from } });
  }
  return kind === "merge"
    ? asUser(world, "mergeTags", { body: { from, into: to } })
    : asUser(world, "renameTag", { body: { from, to } });
};

const nextPass = () => runTasks(world, Date.now() + 60_000);

const card = (id: string) =>
  documents(world, vault.cards).find((row) => row.id === id);

const operation = (id: string) =>
  documents(world, vault.tagOperations).find((row) => row.id === id);

const summary = () => Effect.runSync(listTagSummary(world.stores)).items;

const tagCounts = () =>
  Object.fromEntries(summary().map((item) => [item.name, item.count]));

it.live("a suggested tag someone keeps is their newest tag", () =>
  Effect.gen(function* () {
    const id = yield* insert({ aiTags: ["zeta"] });
    yield* Effect.sleep(5);
    yield* insert({ tags: ["alpha"] });
    expect((yield* listTags(world.stores)).recent).toEqual(["alpha"]);
    yield* Effect.sleep(5);
    yield* asUser(world, "updateCard", {
      params: { cardId: id },
      body: { tags: ["zeta"] },
    });
    expect((yield* listTags(world.stores)).recent).toEqual(["zeta", "alpha"]);
  })
);

describe("tags saved with a leading #", () => {
  it.live(
    "stay on edits, bulk removes and merges name them, a rename drops the #",
    () =>
      Effect.gen(function* () {
        const id = yield* insert({ tags: ["#x", "old"] });
        yield* asUser(world, "updateCard", {
          params: { cardId: id },
          body: { tags: ["#x", "old", "#new"] },
        });
        expect(card(id)?.tags).toEqual(["#x", "old", "new"]);
        yield* asUser(world, "bulkCards", {
          body: {
            operation: "removeTags",
            items: [{ cardId: id, tags: ["#x"] }],
          },
        });
        expect(card(id)?.tags).toEqual(["old", "new"]);
        yield* start("rename", "old", "#Fresh");
        yield* nextPass();
        expect(card(id)?.tags).toEqual(["Fresh", "new"]);
        const other = yield* insert({ tags: ["#keep"] });
        yield* start("merge", "new", "#keep");
        yield* nextPass();
        expect(card(id)?.tags).toEqual(["Fresh", "#keep"]);
        expect(card(other)?.tags).toEqual(["#keep"]);
        expect(yield* start("rename", "Fresh", "#")).toMatchObject({
          status: 400,
          body: { code: "INVALID_INPUT", error: "Name the tag" },
        });
      })
  );
});

describe("imported tags", () => {
  it.live("keep the names their file wrote, # and all", () =>
    Effect.gen(function* () {
      const outcome = yield* vaultWrite(
        world.writeStores,
        {
          env: world.env,
          global: world.writeStores.global,
          now: Date.now(),
          teakUserId: TEAK_USER,
        },
        (ctx) =>
          createCardForUser(
            ctx,
            { content: "imported", tags: ["#secret", "#Reading"] },
            { source: "import" }
          )
      );
      const row = card(outcome.cardId);
      expect(row?.tags).toEqual(["#secret", "#Reading"]);
      expect(row?.isHidden).toBeUndefined();
    })
  );
});

describe("tag operations", () => {
  it.live(
    "progress is recorded, and the next pass, 2 s later, completes it",
    () =>
      Effect.gen(function* () {
        const count = 30;
        for (let index = 0; index < count; index += 1) {
          yield* insert({ tags: ["bulk"], createdAt: 1000 + index });
        }
        yield* insert({ tags: ["unrelated"] });

        const { body: started } = yield* start("delete", "BULK");
        expect(started).toMatchObject({ from: "bulk", total: count });
        expect(operation(started.id)).toMatchObject({
          status: "running",
          total: count,
          processed: count,
          changed: count,
          pass: 2,
          passChanged: 0,
        });
        expect(operation(started.id)?.cursor).toBeUndefined();
        expect(
          (yield* callV1(world, "getTagOperation", {
            operationId: started.id,
          })).body
        ).toMatchObject({ isProcessing: true, status: "running" });
        expect(queuedTasks(world)).toMatchObject([
          {
            name: "tags.runTagOperationBatch",
            args: { operationId: started.id },
          },
        ]);
        expect(tagCounts()).toEqual({ unrelated: 1 });
        expect(summary()).toEqual([{ name: "unrelated", count: 1 }]);

        yield* nextPass();
        expect(queuedTasks(world)).toEqual([]);
        const done = yield* asUser(world, "getTagOperation", {
          params: { operationId: started.id },
        });
        expect(done.body).toMatchObject({
          id: started.id,
          status: "completed",
          total: count,
          processed: count,
          changed: count,
          completedAt: expect.any(Number),
        });
        expect(
          (yield* asUser(world, "getLatestTagOperation")).body.operation
        ).toMatchObject({ id: started.id, status: "completed" });
        expect(
          yield* callV1(world, "getTagOperation", { operationId: started.id })
        ).toMatchObject({
          status: 200,
          body: {
            id: started.id,
            kind: "delete",
            to: null,
            status: "completed",
            isProcessing: false,
            error: null,
          },
        });
      })
  );

  it.live(
    "a merge dedupes, keeping the casing a card already uses for the target",
    () =>
      Effect.gen(function* () {
        const hasBoth = yield* insert({ tags: ["UX", "Research", "ux"] });
        const onlySource = yield* insert({ tags: ["ux"] });
        yield* insert({ tags: ["research"] });

        expect(yield* start("merge", "ux", "UX")).toMatchObject({
          status: 400,
          body: {
            code: "INVALID_INPUT",
            error: "Choose a different tag to merge into",
          },
        });
        yield* start("merge", "ux", "research");
        expect(card(hasBoth)?.tags).toEqual(["Research"]);
        expect(card(onlySource)?.tags).toEqual(["research"]);
        expect(tagCounts()).toEqual({ research: 3 });
      })
  );

  it.live(
    "a merge keeps one target when the user and AI tags each have one",
    () =>
      Effect.gen(function* () {
        const id = yield* insert({
          tags: ["draft", "keep"],
          aiTags: ["Final"],
        });
        const reverse = yield* insert({ tags: ["final"], aiTags: ["draft"] });
        yield* start("merge", "draft", "final");
        expect(card(id)?.tags).toEqual(["keep"]);
        expect(card(id)?.aiTags).toEqual(["Final"]);
        expect(card(reverse)?.tags).toEqual(["final"]);
        expect(card(reverse)?.aiTags).toBeUndefined();
      })
  );

  it.live("folders follow a renamed, merged or deleted tag", () =>
    Effect.gen(function* () {
      yield* insert({ tags: ["proj", "urgent", "later"] });
      const folder = (fields: Record<string, unknown>) =>
        doc("folders", {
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
      yield* world.put("folders", [work, smart, triage]);
      const read = (id: string) =>
        documents(world, vault.folders).find((row) => row.id === id);

      yield* start("rename", "proj", "project");
      yield* nextPass();
      expect(read(work.id)).toMatchObject({
        autoTags: ["project", "urgent"],
        autoFileQuery: "tag:project type:link",
      });
      expect(read(work.id)?.updatedAt).toBeGreaterThan(1000);
      expect(read(smart.id)?.query).toBe(
        "(tag:project OR tag:other) -tag:projector"
      );

      yield* start("merge", "urgent", "project");
      yield* nextPass();
      expect(read(work.id)?.autoTags).toEqual(["project"]);

      yield* start("delete", "later");
      yield* nextPass();
      expect(read(triage.id)?.autoTags).toBeUndefined();
      expect(read(triage.id)?.hasRules).toBeUndefined();
    })
  );

  it.live(
    "renaming onto an existing tag suggests a merge; a case-only rename relabels",
    () =>
      Effect.gen(function* () {
        const id = yield* insert({ tags: ["design", "Web"] });
        expect(yield* start("rename", "design", "WEB")).toMatchObject({
          status: 409,
          body: {
            code: "TAG_EXISTS",
            error: 'A tag named "WEB" already exists. Merge into it instead.',
          },
        });
        const { body } = yield* start("rename", "design", "Design");
        expect(card(id)?.tags).toEqual(["Design", "Web"]);
        expect(summary()).toEqual([
          { name: "design", count: 1, label: "Design" },
          { name: "web", count: 1, label: "Web" },
        ]);
        expect(operation(body.id)).toMatchObject({ pass: 2, changed: 1 });
        yield* nextPass();
        expect(operation(body.id)).toMatchObject({
          status: "completed",
          processed: 1,
          changed: 1,
        });
      })
  );

  it.live("refuses missing tags and bad names", () =>
    Effect.gen(function* () {
      yield* insert({ tags: ["real"] });
      expect(yield* start("delete", "ghost")).toMatchObject({
        status: 404,
        body: { code: "NOT_FOUND", error: "Tag not found" },
      });
      expect(yield* start("rename", "real", "   ")).toMatchObject({
        status: 400,
        body: { code: "INVALID_INPUT", error: "`to`: Name the tag" },
      });
      expect(
        (yield* start("rename", "real", "x".repeat(65))).body.error
      ).toContain("64 characters");
      expect(documents(world, vault.tagOperations)).toEqual([]);
    })
  );

  it.live("one operation runs at a time; a stalled one is replaced", () =>
    Effect.gen(function* () {
      yield* insert({ tags: ["a", "b"] });
      const { body: first } = yield* start("rename", "a", "alpha");
      expect(yield* start("delete", "b")).toMatchObject({
        status: 409,
        body: {
          code: "TAG_OPERATION_RUNNING",
          error: "Another tag change is still running",
        },
      });
      yield* new VaultDocs(world.writeStores.vault).patch(
        vault.tagOperations,
        first.id,
        { updatedAt: Date.now() - TAG_OPERATION_STALL_MS - 1 }
      );
      const second = yield* start("delete", "b");
      expect(second.body.status).toBe("running");
      expect(operation(first.id)).toMatchObject({
        status: "failed",
        error: "Stopped before it finished",
        completedAt: expect.any(Number),
      });
    })
  );

  it.live("stands down while the account is being deleted", () =>
    Effect.gen(function* () {
      const id = yield* insert({ tags: ["keep-me", "other"] });
      const { body } = yield* start("rename", "other", "else");
      yield* markVaultDeleting(world.writeStores.vault, Date.now());
      yield* nextPass();
      expect(operation(body.id)).toMatchObject({ status: "running", pass: 2 });
      expect(yield* start("delete", "keep-me")).toMatchObject({
        status: 409,
        body: { code: "CONFLICT", error: "This account is being deleted" },
      });
      expect(card(id)?.tags).toEqual(["keep-me", "else"]);
    })
  );
});
