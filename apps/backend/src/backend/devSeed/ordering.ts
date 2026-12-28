import { Effect } from "effect";
import {
  type CompletedCardDef,
  insertCompletedCards,
} from "../cards/completedCards";
import {
  ALREADY_SEEDED,
  palette,
  SCENARIO_MARKER,
  type SeedPack,
  seededCardByUrl,
} from "./cards";

// `ordering`: 1,000 cards saved over ten years but inserted in shuffled
// order, 200 a page. A page whose first link is already saved counts as
// seeded.

export const ORDERING_SCENARIO_SIZE = 1000;
export const ORDERING_SCENARIO_PAGE_SIZE = 200;
const ORDERING_START = Date.UTC(2016, 0, 1);
const ORDERING_SPAN = Date.UTC(2026, 0, 1) - ORDERING_START;
const ORDERING_TYPES = ["text", "quote", "link", "palette"] as const;

const orderingIndexAt = (position: number) =>
  (position * 389) % ORDERING_SCENARIO_SIZE;

const orderingHex = (seed: number) =>
  `#${(Math.floor(((seed + 1) * 2_654_435_761) / 256) % 0x1_00_00_00)
    .toString(16)
    .padStart(6, "0")}`;

export const orderingScenarioCard = (position: number): CompletedCardDef => {
  const index = orderingIndexAt(position);
  const createdAt =
    ORDERING_START +
    Math.floor((index / ORDERING_SCENARIO_SIZE) * ORDERING_SPAN);
  const label = `#${String(index).padStart(4, "0")} saved ${new Date(createdAt).toISOString().slice(0, 10)}`;
  const type = ORDERING_TYPES[index % ORDERING_TYPES.length];
  const base = {
    createdAt,
    tags: ["scenario-ordering"],
    isFavorited: index % 7 === 0 || undefined,
    isDeleted: index % 50 === 0 || undefined,
  };
  if (type === "link") {
    const url = `https://example.com/ordering/${index}#${SCENARIO_MARKER}-ordering`;
    return {
      ...base,
      type,
      content: url,
      url,
      metadataTitle: `Link ${label}`,
    };
  }
  if (type === "palette") {
    return {
      ...base,
      ...palette(`Palette ${label}`, [
        orderingHex(index),
        orderingHex(index + 500),
      ]),
    };
  }
  return {
    ...base,
    type: type ?? "text",
    content: type === "quote" ? `"Quote ${label}"` : `Note ${label}`,
  };
};

export const orderingScenarioPage = (page: number): CompletedCardDef[] => {
  const start = page * ORDERING_SCENARIO_PAGE_SIZE;
  const end = Math.min(
    start + ORDERING_SCENARIO_PAGE_SIZE,
    ORDERING_SCENARIO_SIZE
  );
  return Array.from({ length: Math.max(0, end - start) }, (_, offset) =>
    orderingScenarioCard(start + offset)
  );
};

export const orderingPack: SeedPack = {
  name: "ordering",
  description:
    "1,000 cards saved over ten years but inserted in shuffled order; each names its index and saved date. 200 per page.",
  seed: (bg, { page }) =>
    bg.writing(
      Effect.fnUntraced(function* (ctx) {
        const pageCards = orderingScenarioPage(page);
        if (pageCards.length === 0) {
          return ALREADY_SEEDED;
        }
        const marker = pageCards.find((card) => card.url)?.url;
        if (marker && (yield* seededCardByUrl(ctx, marker))) {
          return ALREADY_SEEDED;
        }
        yield* insertCompletedCards(ctx, pageCards, { hasPremium: true });
        return { status: "seeded", cards: pageCards.length };
      })
    ),
};
