import {
  type CardType,
  COLOR_CARD_TYPES,
  type ColorHueBucket,
  normalizeHueFilters,
  normalizeVisualStyleFilters,
  VISUAL_STYLE_CARD_TYPES,
  type VisualStyle,
} from "@teak/shared/constants";
import { SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION } from "@teak/shared/search/constants";
import {
  type CardListSort,
  compareCardsBySavedAt,
} from "@teak/shared/search/sort";
import { matchesVisualFilters } from "@teak/shared/search/visualFilters";
import { isCardHidden } from "@teak/shared/tags";
import { normalizeHexFilters } from "@teak/shared/utils/colorUtils";
import { Effect } from "effect";
import type { CardDoc } from "../cards/finish";
import type { CardListScope } from "../cards/list";
import type { InvalidCursorError } from "../reads/appApi";
import type { ReadContext } from "../reads/context";
import { type CreatedAtRange, cardSavedAt, isSavedAtInRange } from "./common";
import { cardListRange, takeRange } from "./lists";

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

interface VisualFilterArgs {
  hexFilters?: string[];
  hueFilters?: string[];
  styleFilters?: string[];
}

/** The filters Teak knows, and whether a colour isn't one. */
export const readVisualFilters = (
  args: VisualFilterArgs
): VisualFilterState & { hasInvalidHex: boolean } => {
  const { normalized: hexes, invalid } = normalizeHexFilters(args.hexFilters);
  const styleFilters = capped(normalizeVisualStyleFilters(args.styleFilters));
  const hueFilters = capped(normalizeHueFilters(args.hueFilters));
  const hexFilters = capped(hexes);
  return {
    styleFilters,
    hueFilters,
    hexFilters,
    hasInvalidHex: invalid.length > 0,
    hasVisualFilters: Boolean(styleFilters || hueFilters || hexFilters),
  };
};

export const normalizeVisualFilterArgs = (
  args: VisualFilterArgs
): Effect.Effect<VisualFilterState> => {
  const { hasInvalidHex, ...filters } = readVisualFilters(args);
  return hasInvalidHex
    ? Effect.die(new Error("Invalid hexFilters"))
    : Effect.succeed(filters);
};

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

export const findVisualMatches = Effect.fnUntraced(function* (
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
): Effect.fn.Return<CardDoc[], InvalidCursorError> {
  if (!options.visualFilters.hasVisualFilters) {
    return [];
  }
  const sort = options.sort ?? "newest";
  const perType = yield* Effect.forEach(
    visualTypesWithin(options.types, options.visualFilters),
    Effect.fnUntraced(function* (type) {
      const rows = yield* takeRange(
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
    })
  );
  return perType
    .flat()
    .sort((a, b) => compareCardsBySavedAt(a, b, sort))
    .slice(0, options.limit);
});
