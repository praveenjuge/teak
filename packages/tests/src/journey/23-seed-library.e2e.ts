import { spawn } from "node:child_process";
import { SEED_SETS } from "@teak/scripts/seed/cards";
import type { TeakClient } from "teak-sdk";
import { clientFor, createApiAccount } from "../helpers/app";
import { env } from "../helpers/env";
import { expect, test } from "../helpers/test";

// `bun run seed <set>` from the repository root, as a person runs it.
const runSeed = async (args: string[], apiKey: string) => {
  const proc = spawn("bun", ["run", "seed", ...args], {
    cwd: new URL("../../../../", import.meta.url).pathname,
    env: { ...process.env, TEAK_API_KEY: apiKey, TEAK_API_URL: env.apiUrl },
  });
  let output = "";
  proc.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  proc.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  const code = await new Promise<number | null>((resolve) => {
    proc.on("close", resolve);
  });
  if (code !== 0) {
    throw new Error(`bun run seed ${args.join(" ")} failed:\n${output}`);
  }
  return output;
};

const allCards = async (teak: TeakClient) => {
  const items: Awaited<ReturnType<TeakClient["cards"]["list"]>>["items"] = [];
  let cursor: string | undefined;
  do {
    const page = await teak.cards.list({
      cursor,
      include: "content,metadata",
      limit: 100,
    });
    items.push(...page.items);
    cursor = page.pageInfo.nextCursor ?? undefined;
  } while (cursor);
  return items;
};

test("the demo set fills an account once, with folders and favorites", async () => {
  const { apiKey } = await createApiAccount("seed-demo");
  const teak = clientFor(apiKey);
  const demo = SEED_SETS.demo;
  const before = (await allCards(teak)).length;
  const favoritesBefore = (await teak.cards.favorites({ limit: 100 })).items
    .length;

  const check = await runSeed(["demo"], apiKey);
  expect(check).toContain(`0 of ${demo.cards.length} cards found`);
  expect((await allCards(teak)).length, "a check saves nothing").toBe(before);

  const applied = await runSeed(["demo", "--apply"], apiKey);
  expect(applied).toContain(`Saved ${demo.cards.length} cards.`);

  const cards = await allCards(teak);
  expect(cards.length).toBe(before + demo.cards.length);
  const files = demo.cards.filter((card) => card.kind === "file");
  expect(
    cards
      .map((card) => card.fileName)
      .filter((name) => files.some((file) => file.file === name))
      .sort()
  ).toEqual(files.map((file) => file.file).sort());

  const folders = (await teak.folders.list()).items;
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
  const favorites = (await teak.cards.favorites({ limit: 100 })).items;
  expect(favorites.length - favoritesBefore).toBe(
    demo.cards.filter((card) => card.favorite).length
  );

  const again = await runSeed(["demo", "--apply"], apiKey);
  expect(again).toContain(
    `${demo.cards.length} of ${demo.cards.length} cards found`
  );
  expect(again).toContain("Saved 0 cards.");
  expect((await allCards(teak)).length, "a second run saves nothing").toBe(
    before + demo.cards.length
  );
  expect((await teak.folders.list()).items.length).toBe(folders.length);
});

// `--refresh` saves the set a second time, two more minutes at the card
// creation limit, so it is driven by hand (verify-teak api-cli-mcp, Seed).
test("the showcase set leads the library, its first card newest", async () => {
  const { apiKey } = await createApiAccount("seed-showcase");
  const teak = clientFor(apiKey);
  const showcase = SEED_SETS.showcase;

  await runSeed(["showcase", "--apply"], apiKey);
  const first = await allCards(teak);
  const newest = first.slice(0, showcase.cards.length);
  // The set's first card is the newest, so screenshots show it first.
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

  expect(await runSeed(["showcase"], apiKey)).toContain(
    `${showcase.cards.length} of ${showcase.cards.length} cards found; the newest ${showcase.cards.length} cards are all from the set`
  );
});
