import { setSystemTime } from "bun:test";
import { FREE_TIER_LIMIT } from "@teak/shared/constants";
import {
  beforeEach,
  describe,
  expect,
  it,
} from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { listTagSummary } from "../tags/queries";
import {
  putActiveCards,
  type Scenario,
  scenario,
  userDoc,
} from "../test/vaultScenario";
import { asUser, documents, searchHits } from "../test/writeCalls";
import * as vault from "../vault/schema";
import { VaultDocs } from "../writes/store";

// A Teak app's card writes in a test vault, and what each keeps in step
// with the card in the same transaction: search rows and their FTS5 index, tag
// rows, tag counts and the summary, folder rows and counts, card links, the
// embedding ledger, the free plan's count and the outbox.

let world: Scenario;

beforeEach(() =>
  Effect.runPromise(
    Effect.gen(function* () {
      world = yield* scenario();
      yield* world.put("users", [userDoc()]);
    })
  )
);

const create = Effect.fnUntraced(function* (args: Record<string, unknown>) {
  const answer = yield* asUser(world, "createCard", { body: args });
  expect(answer.status).toBe(200);
  return answer.body.cardId as string;
});

const edit = (cardId: string, body: Record<string, unknown>) =>
  asUser(world, "updateCard", { params: { cardId }, body });

const trash = (cardId: string) =>
  asUser(world, "deleteCard", { params: { cardId } });

const card = (id: string) =>
  documents(world, vault.cards).find((row) => row.id === id);

const summary = () => Effect.runSync(listTagSummary(world.stores)).items;

const tagCounts = () =>
  Object.fromEntries(summary().map((item) => [item.name, item.count]));

const runs = (cardId: string) =>
  documents(world, vault.workflowDispatches).filter(
    (row) => row.kind === "cardProcessing" && row.cardId === cardId
  );

const usage = () =>
  documents(world, vault.cards).filter((row) => row.isDeleted !== true).length;

describe("creating a card", () => {
  it.live(
    "stores it with its search row, tags, counts, summary and outbox rows",
    () =>
      Effect.gen(function* () {
        const id = yield* create({
          content: "Citrus tart recipe",
          tags: ["Baking", "food"],
        });
        expect(card(id)).toMatchObject({
          content: "Citrus tart recipe",
          type: "text",
          tags: ["Baking", "food"],
          aiPending: true,
          processingRev: 1,
        });
        expect(searchHits(world, "citrus")).toEqual([id]);
        expect(
          documents(world, vault.cardSearchTags).map((row) => [
            row.tag,
            row.label,
          ])
        ).toEqual([
          ["baking", "Baking"],
          ["food", "food"],
        ]);
        expect(tagCounts()).toEqual({ baking: 1, food: 1 });
        expect(summary()).toEqual([
          { name: "baking", count: 1, label: "Baking" },
          { name: "food", count: 1 },
        ]);
        expect(runs(id)).toMatchObject([
          { state: "pending", rev: 1, params: { cardId: id, rev: 1 } },
        ]);
        expect(
          documents(world, vault.workflowDispatches).find(
            (row) => row.kind === "analyticsEvent"
          )?.params
        ).toMatchObject({
          event: "card_created",
          properties: { card_type: "text" },
        });
        expect(documents(world, vault.cardEmbeddings)).toMatchObject([
          { cardId: id, dueAt: expect.any(Number) },
        ]);
        expect(usage()).toBe(1);
      })
  );

  it.live(
    "reports or restores the link's card in Trash, as the caller asks",
    () =>
      Effect.gen(function* () {
        const id = yield* create({ content: "https://example.com/gone" });
        yield* trash(id);
        expect(usage()).toBe(0);
        const reported = yield* asUser(world, "createCard", {
          body: {
            content: "https://example.com/gone",
            trashedDuplicate: "report",
          },
        });
        expect(reported.body).toMatchObject({ cardId: id, status: "inTrash" });
        const restored = yield* asUser(world, "createCard", {
          body: {
            content: "https://example.com/gone",
            trashedDuplicate: "restore",
          },
        });
        expect(restored.body).toMatchObject({
          cardId: id,
          status: "created",
          resaved: true,
          wasTrashed: true,
        });
        expect(card(id)?.isDeleted).toBeUndefined();
        expect(usage()).toBe(1);
      })
  );

  it.live(
    "refuses a free account at its card limit and leaves nothing behind",
    () =>
      Effect.gen(function* () {
        yield* putActiveCards(world, FREE_TIER_LIMIT);
        const refused = yield* asUser(world, "createCard", {
          body: { content: "one more" },
        });
        expect(refused.status).toBe(400);
        expect(refused.body.code).toBe("CARD_LIMIT_REACHED");
        expect(documents(world, vault.cards)).toHaveLength(FREE_TIER_LIMIT);
        expect(documents(world, vault.workflowDispatches)).toEqual([]);
      })
  );

  it.live(
    "spends the creation limit: the 31st save in a minute is refused",
    () =>
      Effect.gen(function* () {
        setSystemTime(new Date(Date.now()));
        yield* Effect.gen(function* () {
          for (let index = 0; index < 30; index += 1) {
            yield* create({ content: `note ${index}` });
          }
          const refused = yield* asUser(world, "createCard", {
            body: { content: "too many" },
          });
          expect(refused.status).toBe(429);
          expect(refused.body.code).toBe("RATE_LIMITED");
          expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              setSystemTime();
            })
          )
        );
      })
  );
});

describe("editing a card", () => {
  it.live(
    "new content re-indexes it and queues a refresh a minute per card",
    () =>
      Effect.gen(function* () {
        const id = yield* create({ content: "first draft" });
        yield* edit(id, { content: "lemon curd" });
        expect(searchHits(world, "lemon")).toEqual([id]);
        expect(searchHits(world, "draft")).toEqual([]);
        expect(runs(id).map((run) => run.rev)).toEqual([1, 2]);
        expect(runs(id)[1]).toMatchObject({ reset: true });
        yield* edit(id, { content: "lime curd" });
        const [, now, reserved] = runs(id);
        expect(reserved?.notBefore).toBeGreaterThan(
          (now?.notBefore ?? 0) + 59_000
        );
        yield* edit(id, { content: "orange curd" });
        expect(runs(id)).toHaveLength(3);
        expect(card(id)?.content).toBe("orange curd");
      })
  );

  it.live("a tag edit moves rows and counts; a casing-only edit relabels", () =>
    Effect.gen(function* () {
      const one = yield* create({ content: "one", tags: ["Travel"] });
      yield* create({ content: "two", tags: ["travel", "food"] });
      expect(tagCounts()).toEqual({ travel: 2, food: 1 });
      yield* edit(one, { tags: ["Food"] });
      expect(tagCounts()).toEqual({ travel: 1, food: 2 });
      yield* edit(one, { tags: ["FOOD"] });
      const row = documents(world, vault.cardSearchTags).find(
        (tag) => tag.cardId === one
      );
      expect(row).toMatchObject({ tag: "food", label: "FOOD" });
      expect(summary()).toContainEqual({
        name: "food",
        count: 2,
        label: "FOOD",
      });
    })
  );

  it.live("a tag typed with # is the tag #name searches for", () =>
    Effect.gen(function* () {
      const id = yield* create({
        content: "notes",
        tags: ["#Reading", "reading"],
      });
      expect(card(id)?.tags).toEqual(["Reading"]);
      yield* edit(id, { tags: ["Reading", "## web", "#"] });
      expect(card(id)?.tags).toEqual(["Reading", "web"]);
      expect(tagCounts()).toEqual({ reading: 1, web: 1 });
    })
  );

  it.live("moves a card to Trash and back, with its counts", () =>
    Effect.gen(function* () {
      const id = yield* create({ content: "tidy", tags: ["home"] });
      yield* asUser(world, "setCardPinned", {
        params: { cardId: id },
        body: { isPinned: true },
      });
      yield* trash(id);
      expect(card(id)).toMatchObject({
        isDeleted: true,
        deletedAt: expect.any(Number),
      });
      expect(card(id)?.pinPosition).toBeUndefined();
      expect(tagCounts()).toEqual({});
      expect(usage()).toBe(0);
      yield* asUser(world, "restoreCard", { params: { cardId: id } });
      expect(card(id)?.isDeleted).toBeUndefined();
      expect(tagCounts()).toEqual({ home: 1 });
      expect(usage()).toBe(1);
    })
  );
});

describe("deleting for good", () => {
  it.live("takes the card's rows with it and leaves a tombstone", () =>
    Effect.gen(function* () {
      const id = yield* create({ content: "gone soon", tags: ["x"] });
      const [ledger] = documents(world, vault.cardEmbeddings);
      yield* new VaultDocs(world.writeStores.vault).patch(
        vault.cardEmbeddings,
        ledger?.id,
        { shard: 1, hash: "h", dueAt: undefined }
      );
      yield* trash(id);
      const answer = yield* asUser(world, "deleteCard", {
        params: { cardId: id },
        query: { permanent: "true" },
      });
      expect(answer.body).toBeNull();
      expect(documents(world, vault.cards)).toEqual([]);
      expect(documents(world, vault.cardSearchDocuments)).toEqual([]);
      expect(searchHits(world, "soon")).toEqual([]);
      expect(documents(world, vault.cardSearchTags)).toEqual([]);
      expect(tagCounts()).toEqual({});
      expect(documents(world, vault.cardTombstones)).toMatchObject([
        { cardId: id },
      ]);
      const embeddings = documents(world, vault.cardEmbeddings);
      expect(
        embeddings.filter((row) => row.pendingVectorDeleteAt)
      ).toHaveLength(1);
      expect(usage()).toBe(0);
    })
  );

  it.live("empties Trash, three times a minute", () =>
    Effect.gen(function* () {
      const ids = [
        yield* create({ content: "a" }),
        yield* create({ content: "b" }),
        yield* create({ content: "c" }),
      ];
      for (const id of ids.slice(0, 2)) {
        yield* trash(id);
      }
      const emptied = yield* asUser(world, "emptyTrash");
      expect(emptied.body).toEqual({ count: 2, more: false });
      expect(documents(world, vault.cards).map((row) => row.id)).toEqual([
        ids[2],
      ]);
      yield* asUser(world, "emptyTrash");
      yield* asUser(world, "emptyTrash");
      const limited = yield* asUser(world, "emptyTrash");
      expect(limited.status).toBe(429);
      expect(limited.body.code).toBe("RATE_LIMITED");
    })
  );
});

describe("bulk actions", () => {
  it.live(
    "changes each card in a savepoint, and reports the ones that fail",
    () =>
      Effect.gen(function* () {
        const one = yield* create({ content: "one" });
        const two = yield* create({ content: "two", tags: ["keep"] });
        const missing = "m".repeat(32);
        const answer = yield* asUser(world, "bulkCards", {
          body: {
            operation: "addTags",
            items: [one, two, missing].map((cardId) => ({
              cardId,
              tags: ["Shared"],
            })),
          },
        });
        expect(answer.body).toMatchObject({
          failedIds: [missing],
          results: [
            { cardId: one, status: "success" },
            { cardId: two, status: "success" },
            { code: "NOT_FOUND", index: 2, status: "error" },
          ],
        });
        expect(tagCounts()).toEqual({ keep: 1, shared: 2 });
        yield* asUser(world, "bulkCards", {
          body: {
            operation: "delete",
            items: [{ cardId: one }, { cardId: two }],
          },
        });
        expect(tagCounts()).toEqual({});
        expect(usage()).toBe(0);
      })
  );
});

describe("a note's tasks", () => {
  const note = "Groceries\n\n- [ ] Milk\n- [ ] Eggs";

  it.live(
    "ticks one, moves it below the open ones and works nothing out again",
    () =>
      Effect.gen(function* () {
        const id = yield* create({ cardType: "text", content: note });
        const before = card(id);
        const answer = yield* edit(id, {
          tasks: [{ checked: true, line: 2, text: "Milk" }],
        });
        expect(answer.status).toBe(200);
        const content = "Groceries\n\n- [ ] Eggs\n- [x] Milk";
        expect(answer.body.content).toBe(content);
        expect(card(id)).toMatchObject({
          content,
          processingRev: before?.processingRev,
          processingStatus: before?.processingStatus,
        });
        expect(runs(id)).toHaveLength(1);
      })
  );

  it.live(
    "ticks the right one after its line moved, and unticks it again",
    () =>
      Effect.gen(function* () {
        const id = yield* create({ cardType: "text", content: note });
        const tick = (checked: boolean, text: string) =>
          edit(id, { tasks: [{ checked, line: 2, text }] });
        yield* tick(true, "Milk");
        yield* tick(true, "Eggs");
        expect(card(id)?.content).toBe("Groceries\n\n- [x] Eggs\n- [x] Milk");
        yield* tick(false, "Milk");
        expect(card(id)?.content).toBe("Groceries\n\n- [ ] Milk\n- [x] Eggs");
      })
  );

  it.live(
    "refuses a task the note doesn't have, and a card without tasks",
    () =>
      Effect.gen(function* () {
        const id = yield* create({ cardType: "text", content: note });
        const tasks = [
          { checked: true, text: "Milk" },
          { checked: true, text: "Bread" },
        ];
        expect(yield* edit(id, { tasks })).toMatchObject({
          status: 400,
          body: { code: "INVALID_INPUT" },
        });
        expect(card(id)?.content).toBe(note);
        const quote = yield* create({
          cardType: "quote",
          content: "- [ ] Milk",
        });
        expect(
          yield* edit(quote, { tasks: [{ checked: true, text: "Milk" }] })
        ).toMatchObject({ status: 400, body: { code: "TYPE_MISMATCH" } });
      })
  );
});

describe("a palette's colors", () => {
  it.live("a color saved with alpha goes by its RGB and comes back whole", () =>
    Effect.gen(function* () {
      const id = yield* create({
        cardType: "palette",
        content: "#FF000080 #00FF00",
      });
      const hexes = () => card(id)?.colors?.map((color) => color.hex);
      expect(hexes()).toEqual(["#FF000080", "#00FF00"]);
      yield* edit(id, { removeColors: ["#FF0000"] });
      expect(hexes()).toEqual(["#00FF00"]);
      yield* edit(id, { addColors: ["#FF000080"] });
      expect(hexes()).toEqual(["#00FF00", "#FF000080"]);
      // The palette has it already, whatever its alpha.
      yield* edit(id, { addColors: ["#FF0000"] });
      expect(hexes()).toEqual(["#00FF00", "#FF000080"]);
    })
  );
});
