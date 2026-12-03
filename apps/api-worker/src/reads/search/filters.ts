import {
  type CardType,
  COLOR_CARD_TYPES,
  type ColorHueBucket,
  normalizeHueFilters,
  normalizeVisualStyleFilters,
  VISUAL_STYLE_CARD_TYPES,
  type VisualStyle,
} from "@teak/convex/shared/constants";
import { SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION } from "@teak/convex/shared/search/constants";
import {
  type CardListSort,
  compareCardsBySavedAt,
} from "@teak/convex/shared/search/sort";
import { matchesVisualFilters } from "@teak/convex/shared/search/visualFilters";
import { isCardHidden } from "@teak/convex/shared/tags";
import { normalizeHexFilters } from "@teak/convex/shared/utils/colorUtils";
import type { CardDoc } from "../cards/finish";
import type { CardListScope } from "../cards/list";
import type { ReadContext } from "../context";
import { type CreatedAtRange, cardSavedAt, isSavedAtInRange } from "./common";
import { cardListRange, takeRange } from "./lists";

// Style, hue and hex filters, and the card-level checks every search
// applies after its read (`card/visualFilters.ts` on Convex).

export interface VisualFilterState {
  hasVisualFilters: boolean;
  hexFilters?: string[];
  hueFilters?: ColorHueBucket[];
  styleFilters?: VisualStyle[];
}

const capped = <T>(values: T[]): T[] | undefined => {
  const kept = values.slice(0, SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION);
  return kept.length > 0 ? kept : undefined;
};

/** `normalizeVisualFilterArgs`; an invalid hex throws, as on Convex. */
export const normalizeVisualFilterArgs = (args: {
  hexFilters?: string[];
  hueFilters?: string[];
  styleFilters?: string[];
}): VisualFilterState => {
  const { normalized: hexes, invalid } = normalizeHexFilters(args.hexFilters);
  if (invalid.length > 0) {
    throw new Error("Invalid hexFilters");
  }
  const styleFilters = capped(normalizeVisualStyleFilters(args.styleFilters));
  const hueFilters = capped(normalizeHueFilters(args.hueFilters));
  const hexFilters = capped(hexes);
  return {
    styleFilters,
    hueFilters,
    hexFilters,
    hasVisualFilters: Boolean(styleFilters || hueFilters || hexFilters),
  };
};

/** `applyCardLevelFilters`. */
export const applyCardLevelFilters = (
  cards: CardDoc[],
  options: {
    createdAtRange?: CreatedAtRange;
    favoritesOnly?: boolean;
    types?: readonly string[];
    visualFilters: VisualFilterState;
  }
): CardDoc[] =>
  cards.filter(
    (card) =>
      !(
        (options.types?.length && !options.types.includes(card.type)) ||
        (options.favoritesOnly && card.isFavorited !== true)
      ) &&
      isSavedAtInRange(cardSavedAt(card), options.createdAtRange) &&
      matchesVisualFilters(card, options.visualFilters)
  );

const visualTypesWithin = (
  types: readonly CardType[] | undefined,
  visualFilters: VisualFilterState
): readonly CardType[] => {
  const visualTypes = visualFilters.styleFilters?.length
    ? VISUAL_STYLE_CARD_TYPES
    : COLOR_CARD_TYPES;
  return types?.length
    ? visualTypes.filter((type) => types.includes(type))
    : visualTypes;
};

/** `visualFilterTypes`: the types a visual filter can match. */
export const visualFilterTypes = (
  types: readonly CardType[] | undefined,
  visualFilters: VisualFilterState
): readonly CardType[] | "any" | "none" => {
  if (!visualFilters.hasVisualFilters) {
    return types?.length ? types : "any";
  }
  const within = visualTypesWithin(types, visualFilters);
  return within.length > 0 ? within : "none";
};

const VISUAL_SCAN_LIMIT = 1000;

/** `findVisualMatches`: cards of each type that can match, in date order. */
export const findVisualMatches = (
  ctx: Pick<ReadContext, "vault">,
  options: {
    createdAtRange?: CreatedAtRange;
    favoritesOnly?: boolean;
    limit: number;
    scope?: CardListScope;
    sort?: CardListSort;
    types?: CardType[];
    visualFilters: VisualFilterState;
  }
): CardDoc[] => {
  if (!options.visualFilters.hasVisualFilters) {
    return [];
  }
  const sort = options.sort ?? "newest";
  const perType = visualTypesWithin(options.types, options.visualFilters).map(
    (type) => {
      // Convex streams every row, flagged-hidden ones too, and counts each
      // against the scan limit before it drops hidden cards.
      const rows = takeRange(
        ctx,
        cardListRange(
          {
            scope: options.scope,
            favoritesOnly: options.favoritesOnly,
            types: [type],
            includeHidden: true,
            savedAt: options.createdAtRange
              ? {
                  gte: options.createdAtRange.start,
                  lt: options.createdAtRange.end,
                }
              : undefined,
          },
          sort === "oldest" ? "asc" : "desc"
        ),
        VISUAL_SCAN_LIMIT
      );
      return rows
        .filter(
          (card) =>
            !isCardHidden(card) &&
            matchesVisualFilters(card, options.visualFilters)
        )
        .slice(0, options.limit);
    }
  );
  return perType
    .flat()
    .sort((a, b) => compareCardsBySavedAt(a, b, sort))
    .slice(0, options.limit);
};
