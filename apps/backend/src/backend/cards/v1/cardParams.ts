import {
  type ARCHIVED_FILTERS,
  CARD_LIST_INCLUDES,
  type CardListInclude,
  type PUBLIC_API_CARD_SORTS,
  type SearchMode,
} from "@teak/api/contract";
import type { V1Input } from "@teak/api/httpApi";
import type { CardType } from "@teak/shared/constants";
import {
  COLOR_HUE_BUCKETS,
  normalizeColorHueBucket,
  normalizeVisualStyle,
  VISUAL_STYLE_TAXONOMY,
} from "@teak/shared/constants";
import { PUBLIC_API_DEFAULT_LIMIT } from "@teak/shared/service/publicApiLimits";
import { SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION } from "@teak/shared/search/constants";
import { expressionWantsArchived } from "@teak/shared/search/expression";
import {
  combineSearchQueries,
  formatSearchExpression,
  hasSearchQualifiers,
  type PriceBound,
  parseSearchQuery,
  type SearchSimilarity,
} from "@teak/shared/search/qualifiers";
import {
  type SemanticRequest,
  semanticRequestFor,
} from "@teak/shared/search/semantic";
import { tagKey } from "@teak/shared/cards/tags";
import { Effect } from "effect";
import { V1Error } from "../../reads/v1/envelope";
import {
  readVisualFilters,
  type VisualFilterState,
} from "../../search/filters";
import { narrowTypesForQuery } from "../../search/planner";

// `GET /v1/cards`'s query as the read's options. The contract has decoded
// it; what is checked here needs more than one parameter, or a list only the
// search knows.

export type CardsQuery = V1Input<"listCards">["query"];

export type ArchivedFilter = (typeof ARCHIVED_FILTERS)[number];

export const invalidInput = (message: string) =>
  new V1Error(400, "INVALID_INPUT", message);

export const parseOptionalString = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
};

export const parseIncludeSet = (
  value: string | undefined
): Set<CardListInclude> | null => {
  const requested = new Set<CardListInclude>();
  if (!value) {
    return requested;
  }
  const allowed = new Set<string>(CARD_LIST_INCLUDES);
  for (const token of value.split(",")) {
    const normalized = token.trim();
    if (!normalized) {
      continue;
    }
    if (!allowed.has(normalized)) {
      return null;
    }
    requested.add(normalized as CardListInclude);
  }
  return requested;
};

export interface CardQualifiers {
  archivedInTrash?: boolean;
  done?: boolean;
  expression?: string;
  folderNames?: string[];
  gone?: boolean;
  ocrTexts?: string[];
  phrases?: string[];
  prices?: PriceBound[];
  sites?: string[];
  tags?: string[];
  todo?: boolean;
}

/** `CardsQueryOptions` (publicApi/http/shared.ts). */
export interface CardsQueryOptions {
  archived?: ArchivedFilter;
  createdAfter?: number;
  createdBefore?: number;
  cursor?: string;
  favoritesOnly: boolean;
  folder?: string;
  hasQuery: boolean;
  hexFilters?: string[];
  hueFilters?: string[];
  limit: number;
  matchesNothing?: boolean;
  mode: SearchMode;
  pinnedOnly: boolean;
  qualifiers?: CardQualifiers;
  searchQuery?: string;
  semantic: SemanticRequest | null;
  showTrashOnly?: boolean;
  shuffleSeed?: number;
  similarity: SearchSimilarity | null;
  sort?: (typeof PUBLIC_API_CARD_SORTS)[number];
  styleFilters?: string[];
  tag?: string;
  type?: CardType;
  types?: CardType[];
}

const checkVisualFilters = Effect.fnUntraced(function* (
  query: CardsQuery
): Effect.fn.Return<VisualFilterState, V1Error> {
  const { hex = [], hue = [], style = [] } = query;
  for (const [dimension, values] of [
    ["style", style],
    ["hue", hue],
    ["hex", hex],
  ] as const) {
    if (values.length > SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION) {
      return yield* Effect.fail(
        invalidInput(
          `Query parameter \`${dimension}\` accepts at most ${SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION} filters`
        )
      );
    }
  }
  const { hasInvalidHex, ...visual } = readVisualFilters({
    styleFilters: style,
    hueFilters: hue,
    hexFilters: hex,
  });
  if (hasInvalidHex) {
    return yield* Effect.fail(invalidInput("Query parameter `hex` is invalid"));
  }
  for (const [name, values, normalize, accepted] of [
    ["style", style, normalizeVisualStyle, VISUAL_STYLE_TAXONOMY],
    ["hue", hue, normalizeColorHueBucket, COLOR_HUE_BUCKETS],
  ] as const) {
    if (values.some((value) => !normalize(value))) {
      return yield* Effect.fail(
        invalidInput(
          `Query parameter \`${name}\` is not one Teak knows. Use one of: ${accepted.join(", ")}`
        )
      );
    }
  }
  return visual;
});

/** A card search's query as the read's options, or what is wrong with it. */
export const cardsQueryOptions = Effect.fnUntraced(function* (
  params: CardsQuery
): Effect.fn.Return<CardsQueryOptions, V1Error> {
  const { archived, createdAfter, createdBefore, shuffleSeed, sort, trashed } =
    params;
  const similarTo = parseOptionalString(params.similarTo);
  const similarity = similarTo
    ? parseSearchQuery(`like:${similarTo}`).similarity
    : null;
  if (
    params.similarTo !== undefined &&
    !(similarity?.kind === "like" && similarity.cardId === similarTo)
  ) {
    return yield* Effect.fail(
      invalidInput("Query parameter `similarTo` must be a card id")
    );
  }
  const typedQuery = parseOptionalString(params.q);
  const combinedQuery = similarTo
    ? combineSearchQueries(`like:${similarTo}`, typedQuery ?? "")
    : typedQuery;
  const query = combinedQuery ?? undefined;
  const uniqueTypes = [...new Set(params.type)];
  const tag = parseOptionalString(params.tag);
  const visual = yield* checkVisualFilters(params);
  if (sort === "shuffle" && shuffleSeed === undefined) {
    return yield* Effect.fail(
      invalidInput(
        "Query parameter `shuffleSeed` is required with `sort=shuffle` and must be a whole number from 0 to 2147483647"
      )
    );
  }
  if (
    createdAfter !== undefined &&
    createdBefore !== undefined &&
    createdAfter > createdBefore
  ) {
    return yield* Effect.fail(
      invalidInput(
        "`createdAfter` must be less than or equal to `createdBefore`"
      )
    );
  }
  const folder = parseOptionalString(params.folder);
  if (params.folder !== undefined && !(folder && folder.length <= 64)) {
    return yield* Effect.fail(
      invalidInput("Query parameter `folder` must be a folder id")
    );
  }

  const parsed = parseSearchQuery(query ?? "");
  const narrowedTypes = narrowTypesForQuery(parsed, uniqueTypes);
  const resolvedTypes = narrowedTypes ?? [];
  const matchesNothing =
    narrowedTypes === null ||
    combinedQuery === null ||
    (parsed.archived && trashed !== true && archived === "exclude");
  let resolvedArchived = archived;
  if (parsed.archived && trashed !== true) {
    resolvedArchived = "only";
  } else if (
    resolvedArchived === undefined &&
    trashed !== true &&
    expressionWantsArchived(parsed.expression)
  ) {
    resolvedArchived = "include";
  }
  const tags = [
    ...new Set(
      [tag, ...parsed.tags]
        .map((value) => (value ? tagKey(value) : ""))
        .filter((value): value is string => Boolean(value))
    ),
  ];
  const hasQualifiers =
    hasSearchQualifiers(parsed) ||
    parsed.phrases.length > 0 ||
    Boolean(parsed.expression);

  return {
    createdAfter,
    createdBefore,
    cursor: parseOptionalString(params.cursor),
    archived: resolvedArchived,
    folder,
    favoritesOnly: params.favorited === true || parsed.favorite,
    pinnedOnly: params.pinned === true || parsed.pinned,
    ...(matchesNothing ? { matchesNothing } : {}),
    ...(hasQualifiers
      ? {
          qualifiers: {
            archivedInTrash: trashed === true && parsed.archived,
            ...(parsed.done ? { done: true } : {}),
            ...(parsed.expression
              ? { expression: formatSearchExpression(parsed.expression) }
              : {}),
            folderNames: parsed.folders,
            ...(parsed.gone ? { gone: true } : {}),
            ...(parsed.ocrTexts.length > 0
              ? { ocrTexts: parsed.ocrTexts }
              : {}),
            phrases: parsed.phrases,
            prices: parsed.prices,
            sites: parsed.sites,
            tags: tags.slice(1),
            ...(parsed.todo ? { todo: true } : {}),
          },
        }
      : {}),
    showTrashOnly: trashed === true,
    styleFilters: visual.styleFilters,
    hueFilters: visual.hueFilters,
    hexFilters: visual.hexFilters,
    limit: params.limit ?? PUBLIC_API_DEFAULT_LIMIT,
    hasQuery: Boolean(query),
    mode: params.mode ?? "hybrid",
    searchQuery: parsed.text || undefined,
    semantic: semanticRequestFor(parsed),
    similarity: parsed.similarity ?? null,
    sort,
    ...(sort === "shuffle" ? { shuffleSeed } : {}),
    tag: tags[0],
    type: resolvedTypes.length === 1 ? resolvedTypes[0] : undefined,
    types: resolvedTypes.length > 1 ? resolvedTypes : undefined,
  };
});
