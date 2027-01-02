import type { PublicApiOperationId } from "@teak/api/contract";
import { describe, expect, it } from "@teak/shared/testing/effectTest";
import { randomOf } from "@teak/shared/testing/random";
import { Effect } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { fakeCore } from "./test/fakeCore";
import { scenario, userDoc } from "./test/vaultScenario";
import { asUser, runTasks } from "./test/writeCalls";

/**
 * Random edits, and after every few of them each list, count and search must
 * agree with what was done. It finds what nobody wrote a test for: a card a
 * page skips, a count that drifts, an edit that undoes another.
 *
 * A failure names its seed: `EDITS_SEED=7 bun test randomEdits` repeats it.
 */
const SEEDS = process.env.EDITS_SEED
  ? [Number(process.env.EDITS_SEED)]
  : [1, 2, 3, 4, 5, 6];
const EDITS = 60;
const TAGS = ["Tea", "tea", "Slow Cooking", "naïve", "日本", "c++"];
const WORDS = ["harbour", "lantern", "orchard", "saffron", "velvet"];

interface Kept {
  archived: boolean;
  favorited: boolean;
  folders: Set<string>;
  pinned: boolean;
  tags: string[];
  trashed: boolean;
  word: string;
}

const lower = (tag: string) => tag.toLowerCase();
const without = (tags: string[], tag: string) =>
  tags.filter((one) => lower(one) !== lower(tag));
const once = (tags: string[]) =>
  tags.filter(
    (tag, at) => tags.findIndex((one) => lower(one) === lower(tag)) === at
  );

const walk = (seed: number) =>
  Effect.gen(function* () {
    const { chance, pick } = randomOf(seed);
    const world = yield* scenario();
    world.env = fakeCore(() => world).env();
    yield* world.put("users", [userDoc()]);
    const kept = new Map<string, Kept>();
    const folders = new Set<string>();
    const done: string[] = [];

    const call = Effect.fnUntraced(function* (
      id: PublicApiOperationId,
      options: Parameters<typeof asUser>[2] = {}
    ) {
      const answer = yield* asUser(world, id, options);
      if (answer.status >= 400) {
        throw new Error(
          `seed ${seed}: ${id} ${JSON.stringify(options)} answered ${answer.status} ${JSON.stringify(answer.body)} after\n${done.join("\n")}`
        );
      }
      return answer.body;
    });

    const some = (which: (card: Kept) => boolean) => {
      const ids = [...kept].filter(([, card]) => which(card));
      return ids.length > 0 ? pick(ids) : null;
    };
    const live = (card: Kept) => !card.trashed;
    const shown = (card: Kept) => !(card.trashed || card.archived);

    const save = Effect.gen(function* () {
      const word = pick(WORDS);
      const tags = once([pick(TAGS), pick(TAGS)]);
      const { card } = yield* call("createCard", {
        body: { content: `${word} number ${kept.size}`, tags },
      });
      kept.set(card.id, {
        archived: false,
        favorited: false,
        folders: new Set(),
        pinned: false,
        tags,
        trashed: false,
        word,
      });
      return `save ${card.id} ${word} ${tags}`;
    });

    const onCard = (
      which: (card: Kept) => boolean,
      edit: (id: string, card: Kept) => Effect.Effect<string>
    ) =>
      Effect.suspend(() => {
        const found = some(which);
        return found ? edit(...found) : save;
      });

    const edits = [
      save,
      save,
      onCard(live, (cardId, card) =>
        Effect.gen(function* () {
          card.favorited = !card.favorited;
          const isFavorited = card.favorited;
          yield* call("setCardFavorite", {
            body: { isFavorited },
            params: { cardId },
          });
          return `favorite ${cardId} ${isFavorited}`;
        })
      ),
      onCard(shown, (cardId, card) =>
        Effect.gen(function* () {
          card.pinned = !card.pinned;
          const isPinned = card.pinned;
          yield* call("setCardPinned", {
            body: { isPinned },
            params: { cardId },
          });
          return `pin ${cardId} ${isPinned}`;
        })
      ),
      onCard(live, (cardId, card) =>
        Effect.gen(function* () {
          card.archived = !card.archived;
          const isArchived = card.archived;
          if (isArchived) {
            card.pinned = false;
          }
          yield* call("updateCard", {
            body: { isArchived },
            params: { cardId },
          });
          return `archive ${cardId} ${isArchived}`;
        })
      ),
      onCard(live, (cardId, card) =>
        Effect.gen(function* () {
          card.tags = chance(0.2) ? [] : once([pick(TAGS), pick(TAGS)]);
          card.word = pick(WORDS);
          yield* call("updateCard", {
            body: { content: `${card.word} again`, tags: card.tags },
            params: { cardId },
          });
          return `edit ${cardId} ${card.word} ${card.tags}`;
        })
      ),
      onCard(live, (cardId, card) =>
        Effect.gen(function* () {
          card.trashed = true;
          card.pinned = false;
          yield* call("deleteCard", { params: { cardId } });
          return `trash ${cardId}`;
        })
      ),
      onCard(
        (card) => card.trashed,
        (cardId, card) =>
          Effect.gen(function* () {
            card.trashed = false;
            yield* call("restoreCard", { params: { cardId } });
            return `restore ${cardId}`;
          })
      ),
      Effect.gen(function* () {
        const { id } = yield* call("createFolder", {
          body: { name: `Folder ${done.length}` },
        });
        folders.add(id);
        return `folder ${id}`;
      }),
      onCard(live, (cardId, card) =>
        Effect.gen(function* () {
          card.folders = new Set([...folders].filter(() => chance(0.5)));
          yield* call("setCardFolders", {
            body: { folderIds: [...card.folders] },
            params: { cardId },
          });
          return `file ${cardId} in ${[...card.folders]}`;
        })
      ),
      Effect.gen(function* () {
        const [id] = folders;
        if (!id || chance(0.7)) {
          return yield* save;
        }
        folders.delete(id);
        yield* call("deleteFolder", { params: { folderId: id } });
        for (const card of kept.values()) {
          card.folders.delete(id);
        }
        return `delete folder ${id}`;
      }),
      Effect.gen(function* () {
        const several = [...kept].filter(
          ([, card]) => live(card) && chance(0.4)
        );
        if (several.length === 0) {
          return yield* save;
        }
        const operation = pick(["archive", "delete", "favorite"] as const);
        const answer = yield* call("bulkCards", {
          body: {
            items: several.map(([cardId]) => ({
              cardId,
              ...(operation === "favorite" && { isFavorited: true }),
            })),
            operation,
          },
        });
        expect(answer.failedIds).toEqual([]);
        for (const [, card] of several) {
          card.archived ||= operation === "archive";
          card.favorited ||= operation === "favorite";
          card.trashed ||= operation === "delete";
          card.pinned &&= operation === "favorite";
        }
        return `${operation} ${several.map(([id]) => id)}`;
      }),
      Effect.gen(function* () {
        if (chance(0.7)) {
          return yield* save;
        }
        yield* call("emptyTrash");
        yield* settle;
        for (const [id, card] of kept) {
          if (card.trashed) {
            kept.delete(id);
          }
        }
        return "empty Trash";
      }),
      Effect.gen(function* () {
        const from = pick(TAGS);
        if (
          ![...kept.values()].some(
            (card) => without(card.tags, from).length < card.tags.length
          )
        ) {
          return yield* save;
        }
        const drop = chance(0.4);
        const to = pick(TAGS.filter((tag) => lower(tag) !== lower(from)));
        yield* drop
          ? call("deleteTag", { body: { tag: from } })
          : call("mergeTags", { body: { from, into: to } });
        yield* settle;
        for (const card of kept.values()) {
          const rest = without(card.tags, from);
          card.tags =
            drop || rest.length === card.tags.length
              ? rest
              : once([...rest, to]);
        }
        return drop ? `drop tag ${from}` : `merge ${from} into ${to}`;
      }),
    ];

    const settle = Effect.gen(function* () {
      yield* runTasks(
        world,
        (yield* Effect.clockWith((clock) => clock.currentTimeMillis)) + 60_000
      );
    });

    /** Every card of a list, page by page, as someone scrolling reads them. */
    const pages = Effect.fnUntraced(function* (
      id: "listCards" | "listLibraryCards",
      query: Record<string, string>
    ) {
      const found: string[] = [];
      let cursor: string | null = null;
      do {
        const page: {
          items: { id: string }[];
          pageInfo: { nextCursor: string | null };
        } = yield* call(id, {
          query: { limit: "3", ...query, ...(cursor && { cursor }) },
        });
        found.push(...page.items.map((card) => card.id));
        cursor = page.pageInfo.nextCursor;
      } while (cursor);
      return found.sort();
    });

    const agree = Effect.gen(function* () {
      const idsOf = (which: (card: Kept) => boolean) =>
        [...kept]
          .filter(([, card]) => which(card))
          .map(([id]) => id)
          .sort();
      const [folder] = folders;
      const views: [Record<string, string>, (card: Kept) => boolean][] = [
        [{}, shown],
        [{ favorited: "true" }, (card) => shown(card) && card.favorited],
        [{ trashed: "true" }, (card) => card.trashed],
        [{ archived: "only" }, (card) => !card.trashed && card.archived],
        ...TAGS.slice(1).map((tag): (typeof views)[number] => [
          { tag },
          (card) =>
            shown(card) && without(card.tags, tag).length < card.tags.length,
        ]),
        ...WORDS.map((word): (typeof views)[number] => [
          { q: word },
          (card) => shown(card) && card.word === word,
        ]),
        ...(folder
          ? ([
              [{ folder }, (card) => shown(card) && card.folders.has(folder)],
            ] as typeof views)
          : []),
      ];
      const told: Record<string, unknown> = {};
      const meant: Record<string, unknown> = {};
      for (const [query, which] of views) {
        for (const id of ["listCards", "listLibraryCards"] as const) {
          const name = `${id} ${JSON.stringify(query)}`;
          told[name] = yield* pages(id, query);
          meant[name] = idsOf(which);
        }
      }
      told.pinned = yield* pages("listCards", { pinned: "true" });
      meant.pinned = idsOf((card) => shown(card) && card.pinned);

      const { items: tags } = yield* call("listTags");
      told.tags = Object.fromEntries(
        tags.map((tag: { count: number; name: string }) => [
          tag.name,
          tag.count,
        ])
      );
      const counts: Record<string, number> = {};
      for (const card of kept.values()) {
        for (const tag of shown(card) ? card.tags : []) {
          counts[lower(tag)] = (counts[lower(tag)] ?? 0) + 1;
        }
      }
      meant.tags = counts;

      const { items: listed } = yield* call("listFolders");
      told.folders = Object.fromEntries(
        listed.map((one: { cardCount: number; id: string }) => [
          one.id,
          one.cardCount,
        ])
      );
      meant.folders = Object.fromEntries(
        [...folders].map((id) => [
          id,
          idsOf((card) => shown(card) && card.folders.has(id)).length,
        ])
      );
      told.trash = (yield* call("getTrashCount")).count;
      meant.trash = idsOf((card) => card.trashed).length;

      for (const name of Object.keys(meant)) {
        expect(
          told[name],
          `seed ${seed}, ${name}, after\n${done.join("\n")}`
        ).toEqual(meant[name]);
      }
    });

    for (let at = 1; at <= EDITS; at += 1) {
      done.push(yield* pick(edits));
      // Some saves share a millisecond, as an import's do.
      yield* TestClock.adjust(chance(0.5) ? 0 : 1000);
      if (at % 10 === 0) {
        yield* settle;
        yield* agree;
      }
    }
  });

describe("random edits", () => {
  for (const seed of SEEDS) {
    it.effect(`every list and count agrees, seed ${seed}`, () => walk(seed));
  }
});
