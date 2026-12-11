import {
  articleImageObjectKey,
  articlePlainText,
  articleTextObjectKey,
  countWords,
} from "@teak/shared/article";
import { sha256Hex } from "@teak/shared/files/hash";
import { PAGE_ARCHIVE_ROLE } from "@teak/shared/files/pageArchive";
import {
  filesCardKeyPrefix,
  parseFilesKeyPrefix,
} from "@teak/shared/files/storage";
import type { Doc } from "@teak/shared/model";
import {
  stageCompleted,
  stageFailed,
  stagePending,
} from "@teak/shared/processingStatus";
import { codePointLength } from "@teak/shared/utils/codePoints";
import { Effect } from "effect";
import type { GlobalDatabaseFailed } from "../../services/globalDatabase";
import { saveArticleText } from "../../workflows/cardProcessing/vault/articleText";
import { registerOwnedObject } from "../../workflows/cardProcessing/vault/ownership";
import type { BackgroundContext } from "../background/context";
import { putObject } from "../background/core";
import { patchCard } from "../cards/cardWrites";
import {
  type CompletedCardDef,
  insertCompletedCards,
} from "../cards/completedCards";
import { cards } from "../vault/schema";
import {
  ALREADY_SEEDED,
  SCENARIO_MARKER,
  type SeedPack,
  type SeedResult,
  seedCall,
  seededCardByUrl,
  seedObjectKey,
  storeSeedObjects,
} from "./cards";

// `reader-mix`: links for the Read tab in every state. One write adds the cards with their saved copies and article
// states; then the copies, each ready article's Markdown and images are
// stored through the Core Worker, and the article is recorded as the
// workflow records it (`saveArticleText`).

type CardDoc = Doc<"cards">;

export const READER_MIX_TAG = "scenario-reader";
const CAPTURED_AT = Date.UTC(2026, 9, 19, 9);

const markedUrl = (slug: string) =>
  `https://example.com/reader/${slug}#${SCENARIO_MARKER}-reader`;

const svgImage = (hue: number, label: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="675" viewBox="0 0 1200 675"><rect width="1200" height="675" fill="hsl(${hue} 55% 55%)"/><text x="60" y="360" font-family="sans-serif" font-size="64" fill="white">${label}</text></svg>`;

const paragraph = (index: number, topic: string) =>
  `Paragraph ${index + 1} on ${topic}: a garden rewards the patience of whoever tends it, season after season, and the notes kept along the way become the best guide to the next planting. Soil, light and water each ask for attention, and the gardener who writes things down learns which of them matters most in their own plot.`;

const longForm = (): string => {
  const parts = [
    "# The patient garden",
    "",
    "Gardening is mostly waiting, and the waiting is the point.",
  ];
  for (let index = 0; index < 50; index += 1) {
    if (index === 4) {
      parts.push('![Rows of tulips in spring](teak-image:0 "Tulips in April")');
    }
    if (index === 12) {
      // A table's rows sit on consecutive lines: the parts are joined by
      // blank lines, so the table is one part.
      parts.push(
        "## Planting calendar",
        [
          "| Plant | Sow | Harvest |",
          "| --- | --- | --- |",
          "| Tomato | March | August |",
          "| Garlic | October | July |",
          "| A plant with a very long name that makes the table wider than a phone | May | September |",
        ].join("\n")
      );
    }
    if (index === 20) {
      parts.push(
        "> The best time to plant a tree was twenty years ago. The second best time is now."
      );
    }
    if (index === 28) {
      parts.push(
        "## Watering by the numbers",
        [
          "```ts",
          "const litresPerWeek = (area: number, rain: number) =>",
          "  Math.max(0, area * 25 - rain);",
          "```",
        ].join("\n")
      );
    }
    if (index === 36) {
      parts.push("![A watering can on a path](teak-image:1)");
    }
    if (index === 44) {
      parts.push(
        "A link inside a paragraph stays on one line until it can't: https://example.com/a/very/long/address/that/keeps/going/without/any/spaces/at/all/for/the/narrow/screen."
      );
    }
    parts.push(paragraph(index, "the patient garden"));
  }
  parts.push('![Seeds drying on a cloth](teak-image:2 "Saved seeds")');
  return parts.join("\n\n");
};

const NEWS = [
  "City opens three new community gardens",
  "",
  "The council opened three community gardens on Saturday, adding 120 plots for residents on the waiting list.",
  "",
  ...Array.from({ length: 12 }, (_, index) => paragraph(index, "the gardens")),
].join("\n\n");

const RESEARCH = [
  "## Abstract",
  "",
  "We measure how mulch depth changes soil moisture across 48 plots over two growing seasons. Plots with 8 cm of mulch kept 31% more moisture in July than bare plots, with no change in yield. We discuss what this means for gardens in dry summers and how the effect varies with soil type, slope and the kind of mulch used.",
  "",
  "**Keywords:** mulch, soil moisture, drought",
].join("\n\n");

const TEXT_ONLY = Array.from({ length: 18 }, (_, index) =>
  paragraph(index, "a page kept as text")
).join("\n\n");

const ARABIC = Array.from(
  { length: 30 },
  (_, index) =>
    `الفقرة ${index + 1}: الحديقة تكافئ صبر من يعتني بها موسماً بعد موسم، والملاحظات التي يكتبها البستاني تصبح أفضل دليل للزراعة القادمة.`
).join("\n\n");

const JAPANESE = Array.from(
  { length: 30 },
  (_, index) =>
    `第${index + 1}段落：庭は手をかける人の忍耐に季節ごとに応えてくれます。書き留めたメモが、次の植え付けのいちばんの手引きになります。`
).join("\n\n");

const PODCAST = Array.from({ length: 10 }, (_, index) =>
  paragraph(index, "this episode's show notes")
).join("\n\n");

/** About 512 KiB characters, cut like a real article past the cap. */
const truncated = (): string =>
  Array.from({ length: 1560 }, (_, index) =>
    paragraph(index, "a very long page")
  ).join("\n\n");

type ReaderSetup =
  | {
      images?: number;
      lang?: string;
      markdown: () => string;
      ready: true;
      textOnly?: true;
      truncated?: true;
    }
  | { none: true }
  | { stage: "pending" | "failed" };

interface ReaderMixCard {
  byline?: string;
  card: CompletedCardDef;
  setup: ReaderSetup;
}

const readerCard = (
  slug: string,
  title: string,
  category: string,
  setup: ReaderSetup,
  extra: Partial<CompletedCardDef> & { byline?: string } = {}
): ReaderMixCard => {
  const { byline, ...fields } = extra;
  return {
    ...(byline ? { byline } : {}),
    card: {
      content: markedUrl(slug),
      metadata: {
        linkCategory: {
          category,
          fetchedAt: CAPTURED_AT,
          sourceUrl: markedUrl(slug),
        },
      } as never,
      metadataTitle: title,
      tags: [READER_MIX_TAG],
      type: "link",
      url: markedUrl(slug),
      ...fields,
    },
    setup,
  };
};

export const READER_MIX: ReaderMixCard[] = [
  readerCard(
    "long-form",
    "The patient garden: a long read",
    "article",
    { images: 3, markdown: longForm, ready: true },
    { byline: "Ada Gardener" }
  ),
  readerCard("news", "City opens three new community gardens", "news", {
    markdown: () => NEWS,
    ready: true,
  }),
  readerCard(
    "research",
    "Mulch depth and soil moisture in small plots",
    "research",
    { markdown: () => RESEARCH, ready: true },
    { byline: "R. Field, S. Loam" }
  ),
  readerCard("product", "Garden hose, 25 m", "product", { none: true }),
  readerCard("text-only", "A page kept as text only", "article", {
    markdown: () => TEXT_ONLY,
    ready: true,
    textOnly: true,
  }),
  readerCard("arabic", "الحديقة الصبورة", "article", {
    lang: "ar",
    markdown: () => ARABIC,
    ready: true,
  }),
  readerCard("japanese", "忍耐の庭", "article", {
    lang: "ja",
    markdown: () => JAPANESE,
    ready: true,
  }),
  readerCard("truncated", "A page too long to keep whole", "article", {
    markdown: truncated,
    ready: true,
    truncated: true,
  }),
  readerCard("pending", "An article still being prepared", "article", {
    stage: "pending",
  }),
  readerCard("failed", "An article that couldn't be prepared", "article", {
    stage: "failed",
  }),
  readerCard(
    "podcast",
    "Episode 12: The patient garden, with show notes",
    "podcast",
    { markdown: () => PODCAST, ready: true },
    {
      aiTranscript:
        "Welcome to episode twelve. Today we talk about patience in the garden.",
    }
  ),
];

/** A 40 KB page with inline SVG images, as the inliner would write it. */
const stubArchiveHtml = (kind: "full" | "text_only", url: string): string => {
  const header = `<meta charset="utf-8"><meta name="teak-archive" content="${JSON.stringify(
    { capturedAt: CAPTURED_AT, source: "server", url }
  ).replaceAll(
    '"',
    "&quot;"
  )}"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:; media-src 'none'">`;
  if (kind === "text_only") {
    return `<!doctype html><html lang="en"><head>${header}<title>A long page</title></head><body><header><p>Text-only copy</p></header><h1>A long page</h1>${"<p>Only the words of this page were kept, because the whole page was too large.</p>".repeat(40)}</body></html>`;
  }
  const image = (hue: number) =>
    `<img alt="Swatch ${hue}" width="160" height="90" src="data:image/svg+xml;base64,${btoa(
      `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="hsl(${hue} 60% 55%)"/><text x="12" y="50" font-size="18" fill="white">${"Teak ".repeat(200)}</text></svg>`
    )}">`;
  const images = Array.from({ length: 24 }, (_, index) => image(index * 15));
  return `<!doctype html><html lang="en"><head>${header}<title>A saved page</title><style>body{font:16px/1.6 Georgia,serif;max-width:40rem;margin:2rem auto;color:#222}img{border-radius:6px;margin:4px}</style></head><body><h1>A saved page</h1><p>This copy carries its styles and images inside the file.</p>${images.join("")}<p><a href="https://example.com" target="_blank" rel="noopener noreferrer">The original site</a></p></body></html>`;
};

interface ArchiveToStore {
  key: string;
  kind: "full" | "text_only";
  url: string;
}

interface ArticleToStore {
  cardId: string;
  index: number;
}

/**
 * The mix's cards with their saved copies and article states, in one write:
 * a ready article starts pending, to be recorded once its objects are
 * stored. Null when the pack is already seeded.
 */
const insertReaderMix = (
  bg: BackgroundContext
): Effect.Effect<
  {
    archives: ArchiveToStore[];
    articles: ArticleToStore[];
    cards: number;
  } | null,
  GlobalDatabaseFailed
> =>
  bg.writing((ctx) => {
    const first = READER_MIX[0]?.card.url as string;
    if (seededCardByUrl(ctx, first)) {
      return null;
    }
    const { ids } = insertCompletedCards(
      ctx,
      READER_MIX.map(({ card }) => card),
      { hasPremium: true }
    );
    const archives: ArchiveToStore[] = [];
    const articles: ArticleToStore[] = [];
    for (const [index, entry] of READER_MIX.entries()) {
      const cardId = ids[index] as string;
      const card = ctx.docs.get<CardDoc>(cards, cardId);
      if (!card) {
        continue;
      }
      const url = entry.card.url as string;
      const { setup } = entry;
      const kind = "ready" in setup && setup.textOnly ? "text_only" : "full";
      const key = seedObjectKey(ctx, {
        cardId,
        role: PAGE_ARCHIVE_ROLE,
        objectId: "r0",
        fileName: "archive.html",
      });
      archives.push({ key, kind, url });
      let article: CardDoc["processingStatus"] = {};
      if ("none" in setup) {
        article = { article: stageCompleted(CAPTURED_AT) };
      } else if ("stage" in setup) {
        article = {
          article:
            setup.stage === "pending"
              ? stagePending()
              : stageFailed(CAPTURED_AT, "extract_error"),
        };
      } else {
        article = { article: stagePending() };
        articles.push({ cardId, index });
      }
      patchCard(ctx, cardId, {
        pageArchive: {
          bytes: 40_000,
          capturedAt: CAPTURED_AT,
          kind,
          source: "server",
          sourceUrl: url,
          storageKey: key,
        },
        processingStatus: {
          ...(card.processingStatus ?? {}),
          archive: stageCompleted(CAPTURED_AT),
          ...article,
        },
        ...("none" in setup
          ? { article: { status: "none" as const, extractedAt: CAPTURED_AT } }
          : {}),
      });
    }
    return { archives, articles, cards: ids.length };
  });

const encoder = new TextEncoder();

/** Registers `key` as the owner's, then stores `body` there. */
const storeOwned = Effect.fn("devSeed.storeOwned")(function* (
  bg: BackgroundContext,
  key: string,
  body: string,
  contentType: string
) {
  if (
    !(yield* seedCall(() =>
      registerOwnedObject(bg, { key, userId: bg.teakUserId })
    ))
  ) {
    return false;
  }
  yield* seedCall(() =>
    putObject(bg.env, { body: encoder.encode(body), contentType, key })
  );
  return true;
});

/** One ready article's Markdown and images, stored, then recorded. */
const storeArticle = Effect.fn("devSeed.storeArticle")(function* (
  bg: BackgroundContext,
  { cardId, index }: ArticleToStore
) {
  const entry = READER_MIX[index];
  if (!(entry && "ready" in entry.setup)) {
    return;
  }
  const { setup } = entry;
  const prefix = filesCardKeyPrefix(
    parseFilesKeyPrefix(bg.env.R2_KEY_PREFIX),
    bg.teakUserId
  );
  const markdown = setup.markdown();
  const textKey = articleTextObjectKey(
    prefix,
    cardId,
    1,
    yield* Effect.promise(() => sha256Hex(markdown))
  );
  const imageKeys: string[] = [];
  for (let image = 0; image < (setup.images ?? 0); image += 1) {
    const svg = svgImage(image * 110 + 20, `Image ${image + 1}`);
    const key = articleImageObjectKey(
      prefix,
      cardId,
      1,
      yield* Effect.promise(() => sha256Hex(svg))
    );
    yield* storeOwned(bg, key, svg, "image/svg+xml");
    imageKeys.push(key);
  }
  yield* storeOwned(bg, textKey, markdown, "text/markdown; charset=utf-8");
  const plainText = articlePlainText(markdown);
  yield* bg.writing((ctx) =>
    saveArticleText(ctx, {
      cardId,
      textKey,
      searchText: plainText,
      charCount: codePointLength(plainText),
      truncated: setup.truncated === true,
      article: {
        imageKeys,
        wordCount: countWords(plainText),
        ...(entry.card.metadataTitle
          ? { title: entry.card.metadataTitle }
          : {}),
        ...(entry.byline ? { byline: entry.byline } : {}),
        ...(setup.lang ? { lang: setup.lang } : {}),
      },
    })
  );
});

/**
 * `writeReaderMixObjects`: the copies, then each ready article. A failure
 * is logged and stops the rest: the cards stay, their articles pending.
 */
const writeReaderMixObjects = (
  bg: BackgroundContext,
  {
    archives,
    articles,
  }: { archives: ArchiveToStore[]; articles: ArticleToStore[] }
) =>
  storeSeedObjects(
    bg,
    "reader-mix copies and articles",
    Effect.gen(function* () {
      for (const archive of archives) {
        yield* storeOwned(
          bg,
          archive.key,
          stubArchiveHtml(archive.kind, archive.url),
          "text/html"
        );
      }
      for (const article of articles) {
        yield* storeArticle(bg, article);
      }
    })
  );

export const readerMixPack: SeedPack = {
  name: "reader-mix",
  description: `Links for the Read tab in every state: a 3,000-word article with images, code, a wide table and a quote, a news story, a research abstract, a product page that isn't an article, a text-only copy's article, Arabic and Japanese articles, an article cut at 512 KiB characters, one still being prepared, one that failed, and a podcast with an article and a transcript. Copies, Markdown and images are written through the Core Worker. Search \`#${READER_MIX_TAG}\`.`,
  seed: Effect.fn("devSeed.readerMix")(function* (bg) {
    const seeded = yield* insertReaderMix(bg);
    if (!seeded) {
      return ALREADY_SEEDED;
    }
    yield* writeReaderMixObjects(bg, seeded);
    return { status: "seeded", cards: seeded.cards } as SeedResult;
  }),
};
