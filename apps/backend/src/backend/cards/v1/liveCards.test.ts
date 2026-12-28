import { expect, it } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { doc, scenario, userDoc } from "../../test/vaultScenario";
import { asUser } from "../../test/writeCalls";
import { liveCounts, MAX_LIVE_FOLDERS_LENGTH } from "./liveCards";

const card = (content: string, fields: Record<string, unknown> = {}) =>
  doc("cards", {
    content,
    createdAt: 1,
    savedAt: 1,
    type: "text",
    updatedAt: 1,
    ...fields,
  });

const inFolder = (
  folderId: string,
  cardId: string,
  fields: Record<string, unknown> = {}
) =>
  doc("folderCards", {
    addedAt: 1,
    cardCreatedAt: 1,
    cardId,
    cardSavedAt: 1,
    folderId,
    type: "text",
    ...fields,
  });

const folder = (name: string) =>
  doc("folders", { createdAt: 1, kind: "manual", name, updatedAt: 1 });

it.live("the counts are what the app's own reads answer", () =>
  Effect.gen(function* () {
    const world = yield* scenario();
    yield* world.put("users", [userDoc()]);
    const recipes = folder("Recipes");
    const kept = card("kept");
    const trashed = card("trashed", { isDeleted: true });
    yield* world.put("cards", [kept, card("other"), trashed]);
    yield* world.put("folders", [recipes, folder("Empty")]);
    yield* world.put("folderCards", [
      inFolder(recipes.id, kept.id),
      inFolder(recipes.id, trashed.id, { isDeleted: true }),
    ]);
    const counts = liveCounts({ vault: world.stores.vault });

    const both = yield* counts({ cards: true, folders: true });
    const listed = yield* asUser(world, "listFolders");
    expect(both.cardCount).toBe(2);
    expect(JSON.parse(JSON.stringify(both.folders))).toEqual(listed.body.items);
    expect(both.folders).toMatchObject([
      { name: "Empty", cardCount: 0 },
      { name: "Recipes", cardCount: 1 },
    ]);
    expect(yield* counts({ cards: false, folders: false })).toEqual({});
  })
);

it.live("folders too long for a message are left for the app to read", () =>
  Effect.gen(function* () {
    const world = yield* scenario();
    yield* world.put("folders", [folder("a".repeat(MAX_LIVE_FOLDERS_LENGTH))]);
    const counts = liveCounts({ vault: world.stores.vault });
    expect(yield* counts({ cards: true, folders: true })).toEqual({
      cardCount: 0,
    });
  })
);
