#!/usr/bin/env bun
/**
 * Saves one of Teak's sample libraries (`cards.ts`) into an account through
 * the SDK. Safe to run again: it reads the library first and saves only what
 * is missing.
 *
 *   TEAK_API_KEY=teakapi_... bun run seed <demo | showcase> [--apply | --refresh]
 *     [--docs] [--api https://teakvault.com/api]
 *
 * Without `--apply` it only reports what's missing. `--refresh` moves the
 * set's cards to Trash and saves them again, so the set leads the library.
 * `--docs` (showcase, with `--apply` or `--refresh`) also adds what the docs
 * Features shots need: a folder of architecture references, a note linking two
 * cards with `[[`, a note with a table, and a Wikipedia article with a
 * highlight. `TEAK_API_URL` works like `--api`.
 *
 * The key belongs to the account being filled; never a personal account.
 */
import { join } from "node:path";
import { Console, Effect, FileSystem, Schedule, Stream } from "effect";
import {
  type CreateCardInput,
  TeakApiError,
  TeakClient,
  type UploadedFile,
} from "../../packages/sdk/src/effect.ts";
import { staticTokenProvider } from "../../packages/sdk/src/index.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import {
  DOCS_ARTICLE,
  DOCS_FOLDER,
  DOCS_LINKS_NOTE,
  DOCS_TABLE_NOTE,
  SEED_SETS,
  type SeedCard,
  type SeedSet,
  type SeedSetName,
} from "./cards.ts";

const ROOT = join(import.meta.dir, "../..");
const SOURCE = "demo-seed";

const MIME_TYPES: Record<string, string> = {
  jpg: "image/jpeg",
  m4a: "audio/mp4",
  pdf: "application/pdf",
  webp: "image/webp",
};

export const seedFilePath = (card: Extract<SeedCard, { kind: "file" }>) =>
  join(ROOT, card.path ?? join("scripts/seed/files", card.file));

class SeedSetInvalid extends ScriptFailure {}

const mimeType = (file: string) => {
  const type = MIME_TYPES[file.split(".").pop() ?? ""];
  return type
    ? Effect.succeed(type)
    : Effect.fail(
        new SeedSetInvalid({
          message: `Add a MIME type to MIME_TYPES for ${file}`,
        })
      );
};

const normalizeText = (value: string) =>
  value.replace(/["“”]/gu, "").replace(/\s+/gu, " ").trim();

/** What makes a card the same as one already saved. */
export const seedKey = (card: SeedCard): string => {
  if (card.kind === "file") {
    return `file:${card.file}`;
  }
  if (card.kind === "link") {
    return `link:${card.url}`;
  }
  return `text:${normalizeText(card.content)}`;
};

interface SavedCard {
  content?: string | null;
  fileName?: string | null;
  id: string;
  url?: string | null;
}

const savedKeys = (card: SavedCard): string[] => [
  ...(card.url ? [`link:${card.url}`] : []),
  ...(card.fileName ? [`file:${card.fileName}`] : []),
  ...(card.content ? [`text:${normalizeText(card.content)}`] : []),
];

/** The whole library, newest first. */
const readLibrary = Effect.fnUntraced(function* () {
  const teak = yield* TeakClient;
  const pages = yield* teak.cards
    .pages({ include: "content,metadata", limit: 100 })
    .pipe(Stream.runCollect);
  return pages.flatMap((page): SavedCard[] => page.items);
});

const createInput = (
  card: Exclude<SeedCard, { kind: "file" }>
): CreateCardInput => {
  const base = { notes: card.notes, source: SOURCE, tags: card.tags };
  if (card.kind === "link") {
    return { ...base, url: card.url };
  }
  if (card.kind === "text") {
    return { ...base, content: card.content };
  }
  return { ...base, cardType: card.kind, content: card.content };
};

/**
 * Runs a write again when a limit says to wait, for as long as it says: the
 * account's card creation limit (30 a minute) or the API's request limit.
 */
const whenAllowed = <A, R>(
  write: Effect.Effect<A, TeakApiError, R>
): Effect.Effect<A, TeakApiError, R> =>
  write.pipe(
    Effect.retry({
      schedule: Schedule.identity<TeakApiError>().pipe(
        Schedule.addDelay(({ output: error }) =>
          Effect.succeed(Math.max(500, (error.retryAt ?? 0) - Date.now()))
        )
      ),
      while: (error) => error.code === "RATE_LIMITED",
    })
  );

const saveCard = Effect.fnUntraced(function* (card: SeedCard) {
  const teak = yield* TeakClient;
  const fs = yield* FileSystem.FileSystem;
  if (card.kind === "file") {
    // A retry creates the card from the finished upload.
    let uploaded: UploadedFile | undefined;
    const bytes = yield* fs.readFile(seedFilePath(card));
    const type = yield* mimeType(card.file);
    const { cardId } = yield* whenAllowed(
      Effect.suspend(() =>
        teak.cards.createFromFile({
          bytes,
          fileName: card.file,
          mimeType: type,
          notes: card.notes,
          onUploaded: (done) =>
            Effect.sync(() => {
              uploaded = done;
            }),
          source: SOURCE,
          tags: card.tags,
          uploaded,
        })
      )
    );
    return cardId;
  }
  const { cardId } = yield* whenAllowed(teak.cards.create(createInput(card)));
  if ("title" in card && card.title) {
    yield* whenAllowed(
      teak.cards.update(cardId, { metadataTitle: card.title })
    );
  }
  return cardId;
});

export type SeedMode = "check" | "apply" | "refresh";

export const seed = Effect.fn("seed")(function* (
  set: SeedSet,
  mode: SeedMode = "check"
) {
  const teak = yield* TeakClient;
  const fs = yield* FileSystem.FileSystem;
  // Every file is there and has a MIME type before anything is saved.
  for (const card of set.cards) {
    if (card.kind === "file") {
      yield* mimeType(card.file);
      yield* fs.access(seedFilePath(card), { readable: true });
    }
  }
  const keys = new Set(set.cards.map(seedKey));
  const library = yield* readLibrary();
  const inSet = (card: SavedCard) => savedKeys(card).some((k) => keys.has(k));
  const found = new Set(library.flatMap(savedKeys).filter((k) => keys.has(k)));
  const leading = library.findIndex((card) => !inSet(card));
  const missing = set.cards.filter((card) => !found.has(seedKey(card)));
  yield* Console.log(
    `${set.cards.length - missing.length} of ${set.cards.length} cards found; ` +
      `the newest ${leading === -1 ? library.length : leading} cards are all from the set.`
  );
  if (mode === "check") {
    for (const card of missing) {
      yield* Console.log(`missing  ${seedKey(card)}`);
    }
    return { created: 0, missing: missing.length };
  }

  let toSave = missing;
  if (mode === "refresh") {
    const old = library.filter(inSet).map((card) => card.id);
    // One bulk request per 50: a delete per card hits the request limit.
    for (let start = 0; start < old.length; start += 50) {
      const batch = old.slice(start, start + 50);
      const { failedIds } = yield* whenAllowed(
        teak.cards.bulk(
          "delete",
          batch.map((cardId) => ({ cardId }))
        )
      );
      if (failedIds.length > 0) {
        return yield* new ScriptFailure({
          message: `Couldn't move to Trash: ${failedIds.join(", ")}`,
        });
      }
    }
    if (old.length > 0) {
      yield* Console.log(
        `Moved ${old.length} older cards from the set to Trash.`
      );
    }
    toSave = set.cards;
  }

  const folders = new Map(
    (yield* teak.folders.list()).items.map((folder) => [folder.name, folder.id])
  );
  for (const folder of set.folders) {
    if (!folders.has(folder.name)) {
      folders.set(folder.name, (yield* teak.folders.create(folder)).id);
      yield* Console.log(`added    folder ${folder.name}`);
    }
  }

  // The first card in the set ends up newest.
  const byFolder = new Map<string, string[]>();
  for (const card of [...toSave].reverse()) {
    const cardId = yield* saveCard(card);
    if (card.favorite) {
      yield* whenAllowed(teak.cards.setFavorite(cardId, true));
    }
    if (card.folder) {
      byFolder.set(card.folder, [...(byFolder.get(card.folder) ?? []), cardId]);
    }
    yield* Console.log(`added    ${seedKey(card).slice(0, 80)}`);
  }
  for (const [name, cardIds] of byFolder) {
    const folderId = folders.get(name);
    if (!folderId) {
      return yield* new SeedSetInvalid({
        message: `Card names folder ${name}, which the set doesn't have`,
      });
    }
    yield* whenAllowed(teak.folders.addCards(folderId, cardIds));
  }
  yield* Console.log(
    `Saved ${toSave.length} cards. Link previews and AI tags finish in the background.`
  );
  return { created: toSave.length, missing: 0 };
});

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

/** What the docs Features shots add on top of the showcase. */
export const seedDocsExtras = Effect.fn("seedDocsExtras")(function* (
  articleTries = 30
) {
  const teak = yield* TeakClient;
  const cards = yield* readLibrary();
  const byFile = (file: string) => {
    const card = cards.find((item) => item.fileName === file);
    return card
      ? Effect.succeed(card.id)
      : Effect.fail(
          new ScriptFailure({ message: `Missing showcase card ${file}` })
        );
  };
  const hasNote = (heading: string) =>
    cards.some((card) => card.content?.startsWith(`# ${heading}`));
  const note = Effect.fnUntraced(function* (
    heading: string,
    lines: string[],
    tags: string[]
  ) {
    if (hasNote(heading)) {
      yield* Console.log(`exists   note ${heading}`);
      return;
    }
    yield* whenAllowed(
      teak.cards.create({
        cardType: "text",
        content: [`# ${heading}`, "", ...lines].join("\n"),
        source: SOURCE,
        tags,
      })
    );
    yield* Console.log(`added    note ${heading}`);
  });

  const folders = yield* teak.folders.list();
  if (folders.items.some((folder) => folder.name === DOCS_FOLDER)) {
    yield* Console.log(`exists   folder ${DOCS_FOLDER}`);
  } else {
    const folder = yield* teak.folders.create({
      color: "amber",
      name: DOCS_FOLDER,
    });
    yield* teak.folders.addCards(
      folder.id,
      yield* Effect.forEach(FOLDER_IMAGES, byFile)
    );
    yield* Console.log(`added    folder ${DOCS_FOLDER}`);
  }

  yield* note(
    DOCS_LINKS_NOTE,
    [
      `Start from [[Fallingwater|teak:${yield* byFile("Fallingwater.jpg")}]]: stone, water and the house as one composition.`,
      "",
      `Warm the reception with timber, like the [[Curved oak ceiling|teak:${yield* byFile("Curved oak ceiling.jpg")}]], and keep the light low and indirect.`,
    ],
    ["halden"]
  );
  yield* note(
    DOCS_TABLE_NOTE,
    [
      "| Style | Size | Line height | Tracking |",
      "| --- | --- | --- | --- |",
      "| Display | 64 | 72 | -2% |",
      "| Heading | 32 | 40 | -1% |",
      "| Body | 17 | 28 | 0 |",
      "| Caption | 13 | 20 | +2% |",
      "",
      "A sharp serif for headlines, a quiet grotesk for body.",
    ],
    ["halden", "typography"]
  );

  let articleId = cards.find((card) => card.url === DOCS_ARTICLE)?.id;
  if (articleId) {
    yield* Console.log(`exists   link ${DOCS_ARTICLE}`);
  } else {
    articleId = (yield* whenAllowed(
      teak.cards.create({
        source: SOURCE,
        tags: ["architecture", "reading"],
        url: DOCS_ARTICLE,
      })
    )).cardId;
    yield* Console.log(`added    link ${DOCS_ARTICLE}`);
  }
  const id = articleId;
  // The article is read in the background; poll every 5 seconds.
  const article = yield* teak.cards.get(id).pipe(
    Effect.repeat({
      schedule: Schedule.spaced("5 seconds"),
      times: articleTries - 1,
      until: (card) => Boolean(card.article),
    })
  );
  if (!article.article) {
    return yield* new ScriptFailure({
      message: `The article for ${DOCS_ARTICLE} isn't ready yet; run this again`,
    });
  }
  if ((yield* teak.highlights.list(id)).items.length > 0) {
    yield* Console.log("exists   highlight");
  } else {
    yield* teak.highlights.create(id, {
      note: "The brief for the Halden lobby: the building and the landscape as one.",
      quote: HIGHLIGHT,
    });
    yield* Console.log("added    highlight");
  }
});

const USAGE =
  "Usage: TEAK_API_KEY=teakapi_... bun run seed <demo|showcase> [--apply|--refresh] [--docs] [--api URL]";

const isSeedSetName = (name: string | undefined): name is SeedSetName =>
  name !== undefined && name in SEED_SETS;

const main = Effect.fn("seedMain")(function* (argv: string[]) {
  const name = argv[0];
  const token = process.env.TEAK_API_KEY;
  if (!isSeedSetName(name)) {
    return yield* new ScriptFailure({ code: 2, message: USAGE });
  }
  if (!token?.startsWith("teakapi_")) {
    return yield* new ScriptFailure({
      message:
        "Set TEAK_API_KEY to an API key of the account to fill (Settings → API keys).",
    });
  }
  const apiIndex = argv.indexOf("--api");
  let mode: SeedMode = "check";
  if (argv.includes("--refresh")) {
    mode = "refresh";
  } else if (argv.includes("--apply")) {
    mode = "apply";
  }
  const baseUrl =
    (apiIndex >= 0 ? argv[apiIndex + 1] : undefined) ??
    process.env.TEAK_API_URL;
  const program = Effect.gen(function* () {
    const teak = yield* TeakClient;
    const me = yield* teak.me();
    yield* Console.log(
      `Seeding ${name} into ${me.email} (${me.plan}, ${me.cardCount} cards)`
    );
    yield* seed(SEED_SETS[name], mode);
    if (argv.includes("--docs") && mode !== "check") {
      yield* seedDocsExtras();
    }
  });
  yield* program.pipe(
    Effect.catchIf(
      (error) => error instanceof TeakApiError,
      (error) => Effect.fail(new ScriptFailure({ message: error.message }))
    ),
    Effect.provide(
      TeakClient.layer({
        ...(baseUrl ? { baseUrl } : {}),
        tokenProvider: staticTokenProvider(token),
        userAgent: "teak-seed",
      })
    )
  );
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
