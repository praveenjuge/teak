import { documentSize, type Value } from "@teak/api/appApi/wireValue";
import { beforeAll, describe, expect, it } from "@teak/effect-test";
import { Effect } from "effect";
import { listTags } from "../tags/queries";
import { callApp, callV1 } from "../test/readCalls";
import { doc, type Scenario, scenario, userDoc } from "../test/vaultScenario";

// Folder and tag reads against one seeded vault: what each answers, and
// its signed-out and not-found answers.

let world: Scenario;
const HOUR = 60 * 60 * 1000;

const folder = (fields: Record<string, unknown>) =>
  doc("folders", {
    kind: "manual",
    createdAt: 1000,
    updatedAt: 1000,
    ...fields,
    nameKey: String(fields.name).toLowerCase(),
  });

const reading = folder({ name: "reading", createdAt: 3000 });
const archive = folder({
  name: "Archive",
  createdAt: 2000,
  color: "pink",
  autoTags: ["kept"],
  autoFileQuery: "type:link",
  autoFilePaused: true,
});
const smart = folder({ name: "Links", kind: "smart", query: "type:link" });
const leaving = folder({ name: "Being deleted", deletingAt: 5000 });

const card = (fields: Record<string, unknown>) =>
  doc("cards", {
    type: "text",
    createdAt: 1000,
    updatedAt: 1000,
    savedAt: 1000,
    ...fields,
  });

const citrus = card({ content: "Citrus tart recipe", savedAt: 3000 });
const linked = card({
  content: "https://example.com/citrus",
  type: "link",
  url: "https://example.com/citrus",
  savedAt: 2000,
  isFavorited: true,
  hasHighlights: true,
});
const archived = card({
  content: "Archived citrus",
  isArchived: true,
  savedAt: 1500,
  tags: ["citrus"],
});
const trashed = card({ content: "Citrus in the bin", isDeleted: true });

const highlight = (fields: Record<string, unknown>) =>
  doc("highlights", {
    cardId: linked._id,
    source: "reader",
    updatedAt: 1,
    ...fields,
  });

const run = doc("folderRuleRuns", {
  folderId: archive._id,
  status: "done",
  phase: "file",
  filedCount: 2,
  taggedCount: 3,
  createdAt: 1000,
  updatedAt: 1000,
  completedAt: 1500,
  expiresAt: Date.now() + HOUR,
});

const tagRow = (tag: string, fields: Record<string, unknown> = {}) =>
  doc("cardSearchTags", {
    cardId: citrus._id,
    tag,
    type: "text",
    cardCreatedAt: 1,
    cardSavedAt: 1,
    sourceUpdatedAt: 1,
    ...fields,
  });

beforeAll(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
      yield* world.put("folders", [reading, archive, smart, leaving]);
      yield* world.put("cards", [citrus, linked, archived, trashed]);
      yield* world.put("highlights", [
        highlight({ quote: "later", start: 50, end: 60, createdAt: 1 }),
        highlight({ quote: "loose", unanchored: true, createdAt: 0 }),
        highlight({ quote: "first", start: 5, end: 9, createdAt: 2 }),
      ]);
      yield* world.put("folderRuleRuns", [run]);
      yield* world.put("cardSearchTags", [
        tagRow("design"),
        tagRow("design", { cardId: linked._id }),
        tagRow("art"),
        tagRow("old", { isArchived: true }),
      ]);
    })
  )
);

describe("folders", () => {
  it.live("answers no one's folders when signed out", () =>
    Effect.gen(function* () {
      expect(
        (yield* callApp(world, "folders:listFolders", {}, { caller: null }))
          .body
      ).toEqual([]);
      expect(
        (yield* callApp(
          world,
          "folders:getFolder",
          { folderId: reading._id },
          { caller: null }
        )).body
      ).toBeNull();
    })
  );

  it.live("a folder being deleted reads as missing, in the app and /v1", () =>
    Effect.gen(function* () {
      expect(
        (yield* callApp(world, "folders:getFolder", { folderId: leaving._id }))
          .body
      ).toBeNull();
      const answer = yield* callV1(world, "getFolder", {
        folderId: leaving._id,
      });
      expect(answer).toEqual({
        status: 404,
        body: { code: "NOT_FOUND", error: "Folder not found" },
      });
    })
  );
});

describe("folders:previewFolderRule", () => {
  const preview = Effect.fnUntraced(function* (query: string) {
    return (yield* callApp(world, "folders:previewFolderRule", { query })).body;
  });

  it.live(
    "counts the newest cards the rule would file: archived in, Trash out",
    () =>
      Effect.gen(function* () {
        expect(yield* preview("citrus")).toEqual({ matches: 3, capped: false });
        expect(yield* preview("citrus is:fav")).toEqual({
          matches: 1,
          capped: false,
        });
        expect(yield* preview("is:archived")).toEqual({
          matches: 1,
          capped: false,
        });
        expect(yield* preview("citrus -type:link")).toEqual({
          matches: 2,
          capped: false,
        });
      })
  );

  it.live("stops reading at a 4 MiB page budget, then at 500 cards", () =>
    Effect.gen(function* () {
      const large = yield* scenario();
      const big = Array.from({ length: 300 }, (_, index) =>
        card({ content: `citrus ${"x".repeat(20_000)}`, savedAt: index })
      );
      yield* large.put("cards", big);
      const size = documentSize(big[0] as Record<string, Value>);
      expect(
        (yield* callApp(large, "folders:previewFolderRule", {
          query: "citrus",
        })).body
      ).toEqual({ matches: Math.ceil((4 * 1024 * 1024) / size), capped: true });

      const many = yield* scenario();
      yield* many.put(
        "cards",
        Array.from({ length: 501 }, (_, index) =>
          card({ content: "citrus", savedAt: index })
        )
      );
      expect(
        (yield* callApp(many, "folders:previewFolderRule", { query: "citrus" }))
          .body
      ).toEqual({ matches: 500, capped: true });
    })
  );

  it.live("explains a search that can't be a rule", () =>
    Effect.gen(function* () {
      expect(yield* preview("  ")).toEqual({
        error: "Add a search for the cards to file",
      });
      expect(yield* preview("folder:nowhere")).toEqual({
        error: "No folder named nowhere",
      });
      expect((yield* preview("folder:links")).error).toBeString();
    })
  );
});

describe("tags", () => {
  it.live(
    "the summary counts each tag's active cards, in the casing last typed",
    () =>
      Effect.gen(function* () {
        expect(
          (yield* callApp(world, "tags:listTagSummary")).body
        ).toMatchObject({
          isComplete: true,
          isRefreshing: false,
        });
        const local = yield* scenario();
        yield* local.put("cardSearchTags", [
          tagRow("design", { label: "design", sourceUpdatedAt: 1 }),
          tagRow("design", { label: "Design", sourceUpdatedAt: 5 }),
          tagRow("design", {
            label: "DESIGN",
            sourceUpdatedAt: 9,
            isArchived: true,
          }),
          tagRow("design", {
            label: "DeSiGn",
            sourceUpdatedAt: 9,
            isDeleted: true,
          }),
          tagRow("ai-only"),
          tagRow("gone", { isDeleted: true }),
        ]);
        expect((yield* callApp(local, "tags:listTagSummary")).body).toEqual({
          items: [
            { name: "design", count: 2, label: "Design" },
            { name: "ai-only", count: 1 },
          ],
          isComplete: true,
          computedAt: 0,
          isRefreshing: false,
        });
        expect((yield* callV1(local, "listTags")).body).toEqual({
          items: [
            { name: "design", count: 2 },
            { name: "ai-only", count: 1 },
          ],
          isComplete: true,
          recent: ["Design"],
        });
      })
  );

  it.live("recent tags are the last a person added, newest first", () =>
    Effect.gen(function* () {
      const local = yield* scenario();
      yield* local.put("cardSearchTags", [
        tagRow("later", { label: "Later", _creationTime: 1 }),
        tagRow("design", { label: "design", _creationTime: 2 }),
        tagRow("ai-only", { _creationTime: 9 }),
        tagRow("trashed", { label: "x", _creationTime: 9, isDeleted: true }),
        tagRow("later", { label: "LATER", _creationTime: 3 }),
        ...Array.from({ length: 25 }, (_, index) =>
          tagRow(`old${index}`, { label: `old${index}`, _creationTime: 0 })
        ),
      ]);
      const { recent } = yield* listTags(local.stores);
      expect(recent.slice(0, 2)).toEqual(["LATER", "design"]);
      expect(recent).toHaveLength(20);
    })
  );

  it.live("every tag is listed, however many", () =>
    Effect.gen(function* () {
      const local = yield* scenario();
      yield* local.put(
        "cardSearchTags",
        Array.from({ length: 600 }, (_, index) =>
          tagRow(`tag${String(index).padStart(3, "0")}`)
        )
      );
      const listing = yield* listTags(local.stores);
      expect(listing.isComplete).toBe(true);
      expect(listing.items).toHaveLength(600);
      expect(listing.items.at(-1)).toEqual({ name: "tag599", count: 1 });
    })
  );

  it.live("tag operations: the caller's own, by ID, and the latest", () =>
    Effect.gen(function* () {
      const local = yield* scenario();
      const operation = (fields: Record<string, unknown>) =>
        doc("tagOperations", {
          kind: "rename",
          from: "a",
          status: "completed",
          total: 1,
          processed: 1,
          changed: 1,
          updatedAt: 1,
          ...fields,
        });
      const older = operation({ createdAt: 1, to: "b" });
      const newer = operation({ createdAt: 2, kind: "delete" });
      yield* local.put("tagOperations", [older, newer]);
      const latest = (yield* callApp(local, "tags:getLatestTagOperation")).body;
      expect(latest._id).toBe(newer._id);
      const v1 = yield* callV1(local, "getTagOperation", {
        operationId: older._id,
      });
      expect(v1.body).toMatchObject({
        id: older._id,
        to: "b",
        error: null,
        completedAt: null,
      });
    })
  );
});
