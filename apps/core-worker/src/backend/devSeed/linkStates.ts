import type { Doc } from "@teak/api/appApi/model";
import { PAGE_ARCHIVE_ROLE } from "@teak/shared/files/pageArchive";
import { formatDate } from "@teak/shared/linkCategory/providers/common";
import { formatVideoLength } from "@teak/shared/linkCategory/providers/youtube";
import type { PageArchiveFailureReason } from "@teak/shared/pageArchive";
import {
  stageCompleted,
  stageFailed,
  stageInProgress,
} from "@teak/shared/processingStatus";
import { Effect } from "effect";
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
  seededCardByUrl,
  seedObjectKey,
} from "./cards";

// Two packs of link cards in states a local stack can't reach, since it has
// no link-fetch or media Containers:
// `page-archive-mix`: every state of the Details "Archived copy" row.
// `link-transcripts`: Vimeo captions and podcast transcripts to search, an
// episode with none, and a YouTube video's facts.

type CardDoc = Doc<"cards">;

const CAPTURED_AT = Date.UTC(2026, 9, 19, 9);

const markedUrl = (base: string, scenario: string) =>
  `${base}#${SCENARIO_MARKER}-${scenario}`;

/** Inserts `defs` and patches each card's processing, unless seeded before. */
const seedLinks = (
  bg: Parameters<SeedPack["seed"]>[0],
  defs: readonly CompletedCardDef[],
  patches: readonly (Partial<CardDoc> | undefined)[]
) =>
  bg
    .writing((ctx) => {
      const marker = defs[0]?.url;
      if (marker && seededCardByUrl(ctx, marker)) {
        return false;
      }
      const { ids } = insertCompletedCards(ctx, defs, { hasPremium: true });
      for (const [index, cardId] of ids.entries()) {
        const patch = patches[index];
        const card = ctx.docs.get<CardDoc>(cards, cardId);
        if (patch && card) {
          patchCard(ctx, cardId, {
            ...patch,
            processingStatus: {
              ...(card.processingStatus ?? {}),
              ...patch.processingStatus,
            },
          });
        }
      }
      return true;
    })
    .pipe(
      Effect.map(
        (seeded): SeedResult =>
          seeded ? { status: "seeded", cards: defs.length } : ALREADY_SEEDED
      )
    );

export const PAGE_ARCHIVES_TAG = "scenario-page-archives";

type ArchiveCase =
  | { kind: "full" | "text_only"; bytes: number }
  | { kind: "saving" }
  | { kind: "failed"; reason: PageArchiveFailureReason };

export const PAGE_ARCHIVE_CASES: readonly {
  slug: string;
  state: ArchiveCase;
  title: string;
}[] = [
  {
    slug: "full",
    title: "A full copy, 40 KB with its styles and images",
    state: { kind: "full", bytes: 40_960 },
  },
  {
    slug: "text-only",
    title: "A page too large to keep whole",
    state: { kind: "text_only", bytes: 120_000 },
  },
  {
    slug: "saving",
    title: "A copy still being saved",
    state: { kind: "saving" },
  },
  {
    slug: "blocked",
    title: "A page Teak can't open",
    state: { kind: "failed", reason: "blocked_url" },
  },
  {
    slug: "gone",
    title: "A page that no longer exists",
    state: { kind: "failed", reason: "page_gone" },
  },
  {
    slug: "refused",
    title: "A site that turns Teak away",
    state: { kind: "failed", reason: "site_refused" },
  },
];

const archivePatch = (
  bg: Parameters<SeedPack["seed"]>[0],
  slug: string,
  url: string,
  state: ArchiveCase
): Partial<CardDoc> => {
  if (state.kind === "saving") {
    return { processingStatus: { archive: stageInProgress(bg.now()) } };
  }
  if (state.kind === "failed") {
    return {
      processingStatus: { archive: stageFailed(CAPTURED_AT, state.reason) },
    };
  }
  // Only the Details row reads the copy, so none is stored.
  return {
    pageArchive: {
      bytes: state.bytes,
      capturedAt: CAPTURED_AT,
      kind: state.kind,
      source: "server",
      sourceUrl: url,
      storageKey: seedObjectKey(bg, {
        cardId: "seed-page-archives",
        role: PAGE_ARCHIVE_ROLE,
        objectId: slug,
        fileName: "archive.html",
      }),
    },
    processingStatus: { archive: stageCompleted(CAPTURED_AT) },
  };
};

export const pageArchiveMixPack: SeedPack = {
  name: "page-archive-mix",
  description:
    "Link cards in every state of the Details row's Archived copy: a full copy of 40 KB, a text-only copy, one still saving, and copies that failed because Teak can't open the page, the page no longer exists, or the site turns Teak away. Search `#scenario-page-archives`.",
  seed: (bg) => {
    const urls = PAGE_ARCHIVE_CASES.map(({ slug }) =>
      markedUrl(`https://example.com/archives/${slug}`, "page-archives")
    );
    const defs = PAGE_ARCHIVE_CASES.map(
      ({ title }, index): CompletedCardDef => ({
        type: "link",
        content: urls[index] as string,
        url: urls[index],
        metadataTitle: title,
        tags: [PAGE_ARCHIVES_TAG],
        createdAt: CAPTURED_AT + index * 60_000,
      })
    );
    const patches = PAGE_ARCHIVE_CASES.map(({ slug, state }, index) =>
      archivePatch(bg, slug, urls[index] as string, state)
    );
    return seedLinks(bg, defs, patches);
  },
};

export const LINK_TRANSCRIPTS_TAG = "scenario-link-transcripts";

const linkCategory = (
  url: string,
  category: "other" | "podcast",
  facts?: { label: string; value: string }[]
) =>
  ({
    linkCategory: {
      category,
      fetchedAt: CAPTURED_AT,
      sourceUrl: url,
      ...(facts ? { facts } : {}),
    },
  }) as CardDoc["metadata"];

const transcriptLink = (
  base: string,
  title: string,
  category: "other" | "podcast",
  extra: Partial<CompletedCardDef> = {}
): CompletedCardDef => {
  const url = markedUrl(base, "link-transcripts");
  return {
    type: "link",
    content: url,
    url,
    metadataTitle: title,
    metadata: linkCategory(url, category),
    tags: [LINK_TRANSCRIPTS_TAG],
    ...extra,
  };
};

const YOUTUBE_URL = markedUrl(
  "https://www.youtube.com/watch?v=teakseed01",
  "link-transcripts"
);

export const LINK_TRANSCRIPT_CARDS: readonly CompletedCardDef[] = [
  transcriptLink(
    "https://example.com/podcast/tide-pools-42",
    "Episode 42: Tide pools",
    "podcast",
    {
      aiTranscript:
        "Welcome back to the shore. This week a hermit crab trades its shell for a bigger one while the tide goes out.",
    }
  ),
  transcriptLink(
    "https://vimeo.com/900000001",
    "A two-hour Vimeo lecture",
    "other",
    {
      aiTranscript:
        "Good evening. Tonight's lecture starts with the velvet harbor theorem and why it holds for every closed curve.",
    }
  ),
  transcriptLink(
    "https://vimeo.com/900000002",
    "A Vimeo video with Japanese captions",
    "other",
    { aiTranscript: "こんにちは。今日は庭の話をします。" }
  ),
  transcriptLink(
    "https://open.spotify.com/episode/teakseed01",
    "A Spotify episode (no public audio)",
    "podcast"
  ),
  {
    type: "link",
    content: YOUTUBE_URL,
    url: YOUTUBE_URL,
    metadataTitle: "A YouTube talk with channel, length and date",
    metadata: linkCategory(YOUTUBE_URL, "other", [
      { label: "Channel", value: "Example Channel" },
      { label: "Length", value: formatVideoLength("PT1H2M3S") ?? "" },
      { label: "Uploaded", value: formatDate("2026-09-14") ?? "" },
    ]),
    tags: [LINK_TRANSCRIPTS_TAG],
  },
];

export const linkTranscriptsPack: SeedPack = {
  name: "link-transcripts",
  description:
    'Link cards with transcripts to search: a podcast episode ("hermit crab"), a Vimeo lecture ("velvet harbor theorem") and a Vimeo video with Japanese captions, plus a Spotify episode with no transcript and a YouTube video with its channel, length and upload date. Search `#scenario-link-transcripts`.',
  seed: (bg) =>
    seedLinks(
      bg,
      LINK_TRANSCRIPT_CARDS.map((card, index) => ({
        ...card,
        createdAt: CAPTURED_AT + index * 60_000,
      })),
      []
    ),
};
