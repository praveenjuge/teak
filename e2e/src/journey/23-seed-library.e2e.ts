import { spawn } from "node:child_process";
import { SEED_SETS } from "@teak/scripts/seed/cards";
import { Effect } from "effect";
import type { TeakClient } from "teak-sdk";
import { effectTest } from "../effect/suite";
import { clientFor, createApiAccount } from "../helpers/app";
import { env } from "../helpers/env";
import { seedScenario } from "../helpers/seed";
import { expect } from "../helpers/test";

// `bun run seed <set>` from the repository root, as a person runs it.
const runSeed = Effect.fnUntraced(function* (args: string[], apiKey: string) {
  const proc = spawn("bun", ["run", "seed", ...args], {
    cwd: new URL("../../../", import.meta.url).pathname,
    env: { ...process.env, TEAK_API_KEY: apiKey, TEAK_API_URL: env.apiUrl },
  });
  let output = "";
  proc.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  proc.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  const code = yield* Effect.callback<number | null>((resume) => {
    proc.on("close", (status) => resume(Effect.succeed(status)));
    return Effect.sync(() => {
      proc.kill();
    });
  });
  if (code !== 0) {
    return yield* Effect.die(
      new Error(`bun run seed ${args.join(" ")} failed:\n${output}`)
    );
  }
  return output;
});

const allCards = Effect.fnUntraced(function* (teak: TeakClient) {
  const items: Awaited<ReturnType<TeakClient["cards"]["list"]>>["items"] = [];
  let cursor: string | undefined;
  do {
    const page = yield* Effect.promise(() =>
      teak.cards.list({
        cursor,
        include: "content,metadata",
        limit: 100,
      })
    );
    items.push(...page.items);
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return items;
});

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
