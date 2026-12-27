import {
  ARCHIVED_FILTERS,
  CARD_LIST_INCLUDES,
  type CardListInclude,
  PUBLIC_API_CARD_SORTS,
  PUBLIC_API_CARD_TYPES,
  type SearchMode,
} from "@teak/api/contract";
import type { CardType } from "@teak/shared/constants";
import {
  COLOR_HUE_BUCKETS,
  normalizeColorHueBucket,
  normalizeVisualStyle,
  VISUAL_STYLE_TAXONOMY,
} from "@teak/shared/constants";
import {
  PUBLIC_API_DEFAULT_LIMIT,
  PUBLIC_API_MAX_LIMIT,
} from "@teak/shared/publicApiLimits";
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
  isSearchMode,
  type SemanticRequest,
  semanticRequestFor,
} from "@teak/shared/search/semantic";
import { parseShuffleSeed } from "@teak/shared/search/shuffle";
import { tagKey } from "@teak/shared/tags";
import { Effect } from "effect";
import { V1Error } from "../../reads/v1/envelope";
import {
  readVisualFilters,
  type VisualFilterState,
} from "../../search/filters";
import { narrowTypesForQuery } from "../../search/planner";

// `GET /v1/cards`'s query parameters: each checked in a fixed order and
// refused with its own message.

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

export const parseLimit = Effect.fnUntraced(function* (
  raw: string | null
): Effect.fn.Return<number, V1Error> {
  if (raw === null) {
    return PUBLIC_API_DEFAULT_LIMIT;
  }
  const trimmed = raw.trim();
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : 0;
  if (parsed < 1) {
    return yield* Effect.fail(
      invalidInput(
        `Query parameter \`limit\` must be a whole number from 1 to ${PUBLIC_API_MAX_LIMIT}`
      )
    );
  }
  return Math.min(parsed, PUBLIC_API_MAX_LIMIT);
});

export const parseBooleanQuery = (
  value: string | null
): boolean | undefined => {
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
};

export const parseTimestampQuery = (
  value: string | null
): number | undefined => {
  if (!value) {
    return;
  }
  if (value.trim().length === 0) {
    return Number.NaN;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : Number.NaN;
};

export const parseIncludeSet = (
  value: string | null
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

const isOneOf = (values: readonly string[], value: string) =>
  values.includes(value);

const checkVisualFilters = Effect.fnUntraced(function* (
  params: URLSearchParams
): Effect.fn.Return<VisualFilterState, V1Error> {
  for (const dimension of ["style", "hue", "hex"]) {
    if (
      params.getAll(dimension).length > SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION
    ) {
      return yield* Effect.fail(
        invalidInput(
          `Query parameter \`${dimension}\` accepts at most ${SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION} filters`
        )
      );
    }
  }
  const { hasInvalidHex, ...visual } = readVisualFilters({
    styleFilters: params.getAll("style"),
    hueFilters: params.getAll("hue"),
    hexFilters: params.getAll("hex"),
  });
  if (hasInvalidHex) {
    return yield* Effect.fail(invalidInput("Query parameter `hex` is invalid"));
  }
  for (const [name, normalize, accepted] of [
    ["style", normalizeVisualStyle, VISUAL_STYLE_TAXONOMY],
    ["hue", normalizeColorHueBucket, COLOR_HUE_BUCKETS],
  ] as const) {
    if (params.getAll(name).some((value) => !normalize(value))) {
      return yield* Effect.fail(
        invalidInput(
          `Query parameter \`${name}\` is not one Teak knows. Use one of: ${accepted.join(", ")}`
        )
      );
    }
  }
  return visual;
});

const checkFlag = Effect.fnUntraced(function* (
  params: URLSearchParams,
  name: string
) {
  const value = parseBooleanQuery(params.get(name));
  if (params.has(name) && value === undefined) {
    return yield* Effect.fail(
      invalidInput(`Query parameter \`${name}\` must be \`true\` or \`false\``)
    );
  }
  return value;
});

const checkDates = Effect.fnUntraced(function* (params: URLSearchParams) {
  const createdAfter = parseTimestampQuery(params.get("createdAfter"));
  const createdBefore = parseTimestampQuery(params.get("createdBefore"));
  for (const [name, value] of [
    ["createdAfter", createdAfter],
    ["createdBefore", createdBefore],
  ] as const) {
    if (value !== undefined && Number.isNaN(value)) {
      return yield* Effect.fail(
        invalidInput(
          `Query parameter \`${name}\` must be a Unix time in milliseconds`
        )
      );
    }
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
  return { createdAfter, createdBefore };
});

export const parseCardsQueryOptions = Effect.fnUntraced(function* (
  params: URLSearchParams
): Effect.fn.Return<CardsQueryOptions, V1Error> {
  const similarTo = parseOptionalString(params.get("similarTo"));
  const similarity = similarTo
    ? parseSearchQuery(`like:${similarTo}`).similarity
    : null;
  if (
    params.has("similarTo") &&
    !(similarity?.kind === "like" && similarity.cardId === similarTo)
  ) {
    return yield* Effect.fail(
      invalidInput("Query parameter `similarTo` must be a card id")
    );
  }
  const typedQuery = parseOptionalString(params.get("q"));
  const combinedQuery = similarTo
    ? combineSearchQueries(`like:${similarTo}`, typedQuery ?? "")
    : typedQuery;
  const query = combinedQuery ?? undefined;
  const uniqueTypes = [
    ...new Set(
      params
        .getAll("type")
        .map((value) => value.trim())
        .filter(Boolean)
    ),
  ];
  const tag = parseOptionalString(params.get("tag"));
  const sort = parseOptionalString(params.get("sort"));
  const trashed = yield* checkFlag(params, "trashed");
  const archived = parseOptionalString(params.get("archived"));
  if (
    params.has("archived") &&
    !(archived && isOneOf(ARCHIVED_FILTERS, archived))
  ) {
    return yield* Effect.fail(
      invalidInput(
        "Query parameter `archived` must be `exclude`, `only` or `include`"
      )
    );
  }
  const visual = yield* checkVisualFilters(params);
  if (uniqueTypes.some((type) => !isOneOf(PUBLIC_API_CARD_TYPES, type))) {
    return yield* Effect.fail(
      invalidInput(
        `Query parameter \`type\` must be one of: ${PUBLIC_API_CARD_TYPES.join(", ")}`
      )
    );
  }
  if (sort && !isOneOf(PUBLIC_API_CARD_SORTS, sort)) {
    return yield* Effect.fail(
      invalidInput(
        `Query parameter \`sort\` must be one of: ${PUBLIC_API_CARD_SORTS.join(", ")}`
      )
    );
  }
  const mode = parseOptionalString(params.get("mode")) ?? "hybrid";
  if (!isSearchMode(mode)) {
    return yield* Effect.fail(
      invalidInput(
        "Query parameter `mode` must be `hybrid`, `keyword` or `semantic`"
      )
    );
  }
  const shuffleSeed = parseShuffleSeed(params.get("shuffleSeed"));
  if (sort === "shuffle" && shuffleSeed === undefined) {
    return yield* Effect.fail(
      invalidInput(
        "Query parameter `shuffleSeed` is required with `sort=shuffle` and must be a whole number from 0 to 2147483647"
      )
    );
  }
  const { createdAfter, createdBefore } = yield* checkDates(params);
  const favorited = yield* checkFlag(params, "favorited");
  const pinned = yield* checkFlag(params, "pinned");
  const limit = yield* parseLimit(params.get("limit"));
  const folder = parseOptionalString(params.get("folder"));
  if (params.has("folder") && !(folder && folder.length <= 64)) {
    return yield* Effect.fail(
      invalidInput("Query parameter `folder` must be a folder id")
    );
  }

  const parsed = parseSearchQuery(query ?? "");
  const narrowedTypes = narrowTypesForQuery(parsed, uniqueTypes as CardType[]);
  const resolvedTypes = narrowedTypes ?? [];
  const matchesNothing =
    narrowedTypes === null ||
    combinedQuery === null ||
    (parsed.archived && trashed !== true && archived === "exclude");
  let resolvedArchived = archived as ArchivedFilter | undefined;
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
    cursor: parseOptionalString(params.get("cursor")),
    archived: resolvedArchived,
    folder,
    favoritesOnly: favorited === true || parsed.favorite,
    pinnedOnly: pinned === true || parsed.pinned,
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
    limit,
    hasQuery: Boolean(query),
    mode,
    searchQuery: parsed.text || undefined,
    semantic: semanticRequestFor(parsed),
    similarity: parsed.similarity ?? null,
    sort: sort as CardsQueryOptions["sort"],
    ...(sort === "shuffle" ? { shuffleSeed } : {}),
    tag: tags[0],
    type: resolvedTypes.length === 1 ? resolvedTypes[0] : undefined,
    types: resolvedTypes.length > 1 ? resolvedTypes : undefined,
  };
});
