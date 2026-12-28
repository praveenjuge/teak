import { SEED_SETS } from "@teak/scripts/seed/cards";
import { Effect } from "effect";
import { effectTest } from "../effect/suite";
import { clientFor, createApiAccount } from "../helpers/app";
import { seedScenario } from "../helpers/seed";
import { allCards, runSeed } from "../helpers/seed-cli";
import { expect } from "../helpers/test";

effectTest(
  "the showcase set leads the library, its first card newest",
  Effect.gen(function* () {
    const { apiKey, email } = yield* createApiAccount("seed-showcase");
    yield* seedScenario(email, "no-rate-limits");
    const teak = clientFor(apiKey);
    const showcase = SEED_SETS.showcase;

    yield* runSeed(["showcase", "--apply"], apiKey);
    const first = yield* allCards(teak);
    const newest = first.slice(0, showcase.cards.length);
    const lead = showcase.cards[0];
    expect(lead.kind).toBe("file");
    expect(newest[0].fileName).toBe(lead.kind === "file" ? lead.file : "");
    const palette = showcase.cards.find((card) => card.kind === "palette");
    const savedPalette = first.find(
      (card) => palette?.kind === "palette" && card.content === palette.content
    );
    expect(savedPalette?.type).toBe("palette");
    expect(savedPalette?.metadataTitle).toBe(
      palette?.kind === "palette" ? palette.title : ""
    );

    expect(yield* runSeed(["showcase"], apiKey)).toContain(
      `${showcase.cards.length} of ${showcase.cards.length} cards found; the newest ${showcase.cards.length} cards are all from the set`
    );

    // Saved after the set, so the set no longer leads.
    yield* Effect.promise(() => teak.cards.create({ content: "Newer card" }));
    yield* runSeed(["showcase", "--refresh"], apiKey);
    const refreshed = yield* allCards(teak);
    expect(refreshed).toHaveLength(first.length + 1);
    expect(refreshed[0].fileName).toBe(newest[0].fileName);
    expect(refreshed[0].id).not.toBe(newest[0].id);
  })
);
