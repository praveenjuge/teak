import { SEED_SETS } from "@teak/scripts/seed/cards";
import { Effect } from "effect";
import { effectTest } from "../effect/suite";
import { clientFor, createApiAccount } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { allCards, runSeed } from "../helpers/seed-cli";
import { expect } from "../helpers/test";

effectTest(
  "the demo set fills an account once, with folders and favorites",
  Effect.gen(function* () {
    const { apiKey, email } = yield* createApiAccount("seed-demo");
    yield* seedScenario(email, "no-rate-limits");
    const teak = clientFor(apiKey);
    const demo = SEED_SETS.demo;
    const before = (yield* allCards(teak)).length;
    const favoritesBefore = (yield* Effect.promise(() =>
      teak.cards.favorites({ limit: 100 })
    )).items.length;

    const check = yield* runSeed(["demo"], apiKey);
    expect(check).toContain(`0 of ${demo.cards.length} cards found`);
    expect((yield* allCards(teak)).length, "a check saves nothing").toBe(
      before
    );

    const applied = yield* runSeed(["demo", "--apply"], apiKey);
    expect(applied).toContain(`Saved ${demo.cards.length} cards.`);

    const cards = yield* allCards(teak);
    expect(cards.length).toBe(before + demo.cards.length);
    const files = demo.cards.filter((card) => card.kind === "file");
    expect(
      cards
        .map((card) => card.fileName)
        .filter((name) => files.some((file) => file.file === name))
        .sort()
    ).toEqual(files.map((file) => file.file).sort());

    const folders = (yield* Effect.promise(() => teak.folders.list())).items;
    for (const folder of demo.folders) {
      const saved = folders.find((item) => item.name === folder.name);
      expect(
        saved?.kind,
        `${folder.name} is a ${folder.kind ?? "manual"} folder`
      ).toBe(folder.kind ?? "manual");
      if (folder.kind !== "smart") {
        expect(saved?.cardCount, `${folder.name} holds its cards`).toBe(
          demo.cards.filter((card) => card.folder === folder.name).length
        );
      }
    }
    const favorites = (yield* Effect.promise(() =>
      teak.cards.favorites({ limit: 100 })
    )).items;
    expect(favorites.length - favoritesBefore).toBe(
      demo.cards.filter((card) => card.favorite).length
    );

    const again = yield* runSeed(["demo", "--apply"], apiKey);
    expect(again).toContain(
      `${demo.cards.length} of ${demo.cards.length} cards found`
    );
    expect(again).toContain("Saved 0 cards.");
    expect((yield* allCards(teak)).length, "a second run saves nothing").toBe(
      before + demo.cards.length
    );
    expect(
      (yield* Effect.promise(() => teak.folders.list())).items.length
    ).toBe(folders.length);
  })
);
