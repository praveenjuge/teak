import { existsSync } from "node:fs";
import path from "node:path";
import {
  type CardSummary,
  listCards,
  requireCli,
  SEED_DIR,
  teak,
} from "./lib.ts";
import {
  DOCS_ARTICLE,
  DOCS_FOLDER,
  DOCS_LINKS_NOTE,
  DOCS_TABLE_NOTE,
  SHOWCASE,
  type ShowcaseCard,
} from "./showcase.ts";

/**
 * Seeds the showcase library both targets capture, at the top of the CLI's
 * signed-in account (TEAK_API_KEY and TEAK_API_URL apply).
 *
 *   bun scripts/screenshots/seed.ts             reports what's missing
 *   bun scripts/screenshots/seed.ts --apply     adds what's missing
 *   bun scripts/screenshots/seed.ts --refresh   trashes and re-adds the set
 *
 * `--docs` with `--apply` also adds what the docs Features shots need: a
 * folder of architecture references, a note linking two cards with `[[`, a
 * note with a table, and a Wikipedia article with a highlight.
 */

const FILE_TYPES: Record<string, string> = {
  ".jpg": "image",
  ".m4a": "audio",
  ".pdf": "document",
};

const key = (card: ShowcaseCard): string => {
  if (card.kind === "file") {
    return `${FILE_TYPES[path.extname(card.file)]}:${card.file}`;
  }
  if (card.kind === "link") {
    return `link:${card.url}`;
  }
  return `${card.kind}:${card.content}`;
};

const keysFor = (card: CardSummary): string[] => {
  if (card.type === "link") {
    return [`link:${card.url ?? ""}`];
  }
  if (["text", "quote", "palette"].includes(card.type)) {
    return [`${card.type}:${card.content}`];
  }
  return [`${card.type}:${card.metadataTitle ?? ""}`];
};

const addArgs = (card: ShowcaseCard): string[] => {
  const args = ["add"];
  if (card.kind === "file") {
    args.push("--file", path.join(SEED_DIR, card.file));
  } else if (card.kind === "link") {
    args.push(card.url);
  } else {
    args.push(card.content, "--type", card.kind);
  }
  if (card.notes) {
    args.push("--notes", card.notes);
  }
  if (card.tags?.length) {
    args.push("--tags", card.tags.join(","));
  }
  return args;
};

const seedShowcase = async (mode: "check" | "apply" | "refresh") => {
  for (const card of SHOWCASE) {
    if (card.kind === "file" && !existsSync(path.join(SEED_DIR, card.file))) {
      throw new Error(`Missing seed file: ${card.file}`);
    }
    if (card.kind === "file" && !FILE_TYPES[path.extname(card.file)]) {
      throw new Error(
        `Add ${path.extname(card.file)} to FILE_TYPES: ${card.file}`
      );
    }
  }
  const showcaseKeys = new Set(SHOWCASE.map(key));
  const recent = await listCards((cards) => {
    const found = new Set(
      cards.flatMap(keysFor).filter((cardKey) => showcaseKeys.has(cardKey))
    );
    return found.size >= showcaseKeys.size;
  });
  const existing = new Map<string, CardSummary>();
  for (const card of recent) {
    for (const cardKey of keysFor(card)) {
      existing.set(cardKey, card);
    }
  }
  const leading = recent.findIndex(
    (card) => !keysFor(card).some((cardKey) => showcaseKeys.has(cardKey))
  );
  const missing = SHOWCASE.filter((card) => !existing.has(key(card)));
  console.log(
    `${SHOWCASE.length - missing.length} of ${SHOWCASE.length} showcase cards found; ` +
      `the newest ${leading === -1 ? recent.length : leading} cards are all showcase.`
  );
  if (mode === "check") {
    for (const card of missing) {
      console.log(`missing  ${key(card)}`);
    }
    return;
  }
  let toAdd = missing;
  if (mode === "refresh") {
    const ids = recent
      .filter((card) =>
        keysFor(card).some((cardKey) => showcaseKeys.has(cardKey))
      )
      .map((card) => card.id);
    if (ids.length) {
      await teak(["rm", ...ids]);
      console.log(`Moved ${ids.length} older showcase cards to Trash.`);
    }
    toAdd = SHOWCASE;
  }
  for (const card of [...toAdd].reverse()) {
    const created = (await teak(addArgs(card))) as { cardId: string };
    if ("title" in card && card.title) {
      await teak(["cards", "update", created.cardId, "--title", card.title]);
    }
    if (card.favorite) {
      await teak(["fav", created.cardId]);
    }
    console.log(`added    ${key(card)}`);
  }
  console.log(
    `Added ${toAdd.length} cards. Link previews and AI tags finish in the background.`
  );
};

const FOLDER_IMAGES = [
  "Fallingwater.jpg",
  "Axel Towers, Copenhagen.jpg",
  "Curved oak ceiling.jpg",
  "Spiral staircase.jpg",
  "White concrete curves.jpg",
  "Concrete skylights.jpg",
  "Clay vases.jpg",
  "Eames lounge by the fire.jpg",
];
const HIGHLIGHT =
  "The house includes multiple outdoor terraces, which are cantilevered, extending outward from a chimney without support at the opposite end.";

const seedDocsExtras = async () => {
  const cards = await listCards();
  const byTitle = (title: string) => {
    const card = cards.find((item) => item.metadataTitle === title);
    if (!card) {
      throw new Error(`Missing showcase card ${title}`);
    }
    return card.id;
  };
  const hasNote = (heading: string) =>
    cards.some(
      (card) => card.type === "text" && card.content?.startsWith(`# ${heading}`)
    );

  const folders = (await teak(["folders", "ls"])) as {
    items: { name: string }[];
  };
  if (folders.items.some((folder) => folder.name === DOCS_FOLDER)) {
    console.log(`exists   folder ${DOCS_FOLDER}`);
  } else {
    await teak(["folders", "create", DOCS_FOLDER, "--color", "amber"]);
    await teak(["folders", "add", DOCS_FOLDER, ...FOLDER_IMAGES.map(byTitle)]);
    console.log(`added    folder ${DOCS_FOLDER}`);
  }

  if (hasNote(DOCS_LINKS_NOTE)) {
    console.log(`exists   note ${DOCS_LINKS_NOTE}`);
  } else {
    await teak([
      "add",
      [
        `# ${DOCS_LINKS_NOTE}`,
        "",
        `Start from [[Fallingwater|teak:${byTitle("Fallingwater.jpg")}]]: stone, water and the house as one composition.`,
        "",
        `Warm the reception with timber, like the [[Curved oak ceiling|teak:${byTitle("Curved oak ceiling.jpg")}]], and keep the light low and indirect.`,
      ].join("\n"),
      "--type",
      "text",
      "--tags",
      "halden",
    ]);
    console.log(`added    note ${DOCS_LINKS_NOTE}`);
  }

  if (hasNote(DOCS_TABLE_NOTE)) {
    console.log(`exists   note ${DOCS_TABLE_NOTE}`);
  } else {
    await teak([
      "add",
      [
        `# ${DOCS_TABLE_NOTE}`,
        "",
        "| Style | Size | Line height | Tracking |",
        "| --- | --- | --- | --- |",
        "| Display | 64 | 72 | -2% |",
        "| Heading | 32 | 40 | -1% |",
        "| Body | 17 | 28 | 0 |",
        "| Caption | 13 | 20 | +2% |",
        "",
        "A sharp serif for headlines, a quiet grotesk for body.",
      ].join("\n"),
      "--type",
      "text",
      "--tags",
      "halden,typography",
    ]);
    console.log(`added    note ${DOCS_TABLE_NOTE}`);
  }

  let articleId = cards.find((card) => card.url === DOCS_ARTICLE)?.id;
  if (articleId) {
    console.log(`exists   link ${DOCS_ARTICLE}`);
  } else {
    articleId = (
      (await teak(["add", DOCS_ARTICLE, "--tags", "architecture,reading"])) as {
        cardId: string;
      }
    ).cardId;
    console.log(`added    link ${DOCS_ARTICLE}`);
  }
  for (let tries = 0; ; tries += 1) {
    const card = (await teak(["cards", "get", articleId])) as CardSummary;
    if (card.article) {
      break;
    }
    if (tries === 30) {
      throw new Error(
        `The article for ${DOCS_ARTICLE} isn't ready yet; run this again`
      );
    }
    await Bun.sleep(5000);
  }
  const highlights = (await teak(["highlights", "ls", articleId])) as {
    items: unknown[];
  };
  if (highlights.items.length) {
    console.log("exists   highlight");
  } else {
    await teak([
      "highlights",
      "add",
      articleId,
      HIGHLIGHT,
      "--note",
      "The brief for the Halden lobby: the building and the landscape as one.",
    ]);
    console.log("added    highlight");
  }
};

requireCli();
const args = process.argv.slice(2);
let mode: "check" | "apply" | "refresh" = "check";
if (args.includes("--refresh")) {
  mode = "refresh";
} else if (args.includes("--apply")) {
  mode = "apply";
}
await seedShowcase(mode);
if (args.includes("--docs") && mode !== "check") {
  await seedDocsExtras();
}
