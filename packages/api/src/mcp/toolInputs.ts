/**
 * The arguments Teak's MCP tools take, as the Effect Schemas that check
 * them. Tools decode with `onExcessProperty: "error"`, so an argument a tool
 * doesn't declare is refused.
 */
import { MAX_SOURCE_URL_LENGTH } from "@teak/shared/cards/cardSource";
import {
  COLOR_HUE_BUCKETS,
  VISUAL_STYLE_TAXONOMY,
} from "@teak/shared/constants";
import { MAX_PALETTE_COLORS } from "@teak/shared/utils/colorUtils";
import { Exit, Schema, SchemaTransformation } from "effect";
import { PUBLIC_API_BODIES, type PublicApiBodyOperationId } from "../bodies";
import {
  ARCHIVED_FILTERS,
  BULK_CARD_OPERATIONS,
  CARD_LIST_INCLUDES,
  type CardListParam,
  MAX_SHUFFLE_SEED,
  MAX_VISUAL_FILTERS,
  PUBLIC_API_CARD_SORTS,
  PUBLIC_API_CARD_TYPES,
  PUBLIC_API_MAX_BULK_ITEMS,
  PUBLIC_API_MAX_LIMIT,
  SEARCH_MODES,
  SEARCH_QUERY_HELP,
} from "../contract";
import { leafMessage, leaves } from "../issues";
import { documented } from "../schema";

/** At most `max`, in words an agent reads as `` `limit` must be 100 or less ``. */
const atMost = (max: number) =>
  Schema.isLessThanOrEqualTo(max, { message: `must be ${max} or less` });
const atLeast = (min: number) =>
  Schema.isGreaterThanOrEqualTo(min, { message: `must be ${min} or more` });
const wholeNumber = Schema.isInt({ message: "must be a whole number" });

/**
 * A string trimmed, with at least one character left. `keywords` are what
 * the JSON Schema states about the string a caller sends.
 */
export const filled = (
  keywords: Record<string, unknown> = {},
  description?: string
) =>
  Schema.String.annotate(description ? { description } : {})
    .check(documented({ minLength: 1, ...keywords }))
    .pipe(Schema.decodeTo(Schema.String, SchemaTransformation.trim()))
    .check(Schema.isMinLength(1, { message: "can't be blank" }));

export const nonEmptyString = filled();

const ID_PATTERN = /^[A-Za-z0-9_-]+$/;
/** A Teak id; `description` says which one, in the tool's JSON Schema. */
export const teakId = (description?: string) =>
  filled({ pattern: ID_PATTERN.source }, description).check(
    Schema.isPattern(ID_PATTERN, {
      message: "must be an id from Teak, like k57abc...",
    })
  );
export const idSchema = teakId();
export const limitSchema = Schema.Finite.check(
  wholeNumber,
  atLeast(1),
  atMost(PUBLIC_API_MAX_LIMIT)
);
export const cardTypeSchema = Schema.Literals(PUBLIC_API_CARD_TYPES);
export const confirmSchema = Schema.Literal(true);

const described = <S extends Schema.Top>(schema: S, description: string) =>
  schema.annotate({ description });

/** A described string the caller sends trimmed and filled. */
const filledDescribed = (description: string) =>
  Schema.String.annotate({ description })
    .check(documented({ minLength: 1 }))
    .pipe(Schema.decodeTo(Schema.String, SchemaTransformation.trim()))
    .check(Schema.isMinLength(1, { message: "can't be blank" }));

export const cardFiltersShape = {
  q: Schema.optionalKey(described(Schema.String, SEARCH_QUERY_HELP)),
  similarTo: Schema.optionalKey(
    filledDescribed(
      "A card id: only the cards closest to it in meaning (the same as like:<cardId> in q)"
    )
  ),
  mode: Schema.optionalKey(
    described(
      Schema.Literals(SEARCH_MODES),
      "How q finds cards: hybrid (default) matches words and meaning, keyword matches words only, semantic matches meaning only. The response's searchMode says which ran"
    )
  ),
  limit: Schema.optionalKey(limitSchema),
  cursor: Schema.optionalKey(
    filledDescribed("pageInfo.nextCursor from the previous page")
  ),
  type: Schema.optionalKey(
    described(
      Schema.Union([
        cardTypeSchema,
        Schema.Array(cardTypeSchema).check(
          Schema.isMinLength(1, { message: "must name at least one type" })
        ),
      ]),
      "One card type, or several to match any of them"
    )
  ),
  favorited: Schema.optionalKey(
    described(Schema.Boolean, "true lists favorites only")
  ),
  pinned: Schema.optionalKey(
    described(
      Schema.Boolean,
      "true lists only cards pinned to the top of the library; without q they come back in their pinned order"
    )
  ),
  trashed: Schema.optionalKey(
    described(Schema.Boolean, "true lists cards in Trash only")
  ),
  archived: Schema.optionalKey(
    described(
      Schema.Literals(ARCHIVED_FILTERS),
      "Archived cards: exclude (default) leaves them out, only lists just them, include lists them too"
    )
  ),
  folder: Schema.optionalKey(
    filledDescribed("Only cards in this folder id (see teak_v1_list_folders)")
  ),
  tag: Schema.optionalKey(filledDescribed("Exact tag")),
  sort: Schema.optionalKey(
    described(
      Schema.Literals(PUBLIC_API_CARD_SORTS),
      "newest (default) or oldest by saved date; shuffle: a stable random order (needs shuffleSeed); relevance (Best match, with q): the top results by how well they match, and relevanceRanked says whether they were scored; title (A–Z); site (websites A–Z); updated (last edited first); or opened (last opened in a Teak app first)"
    )
  ),
  shuffleSeed: Schema.optionalKey(
    described(
      Schema.Finite.check(wholeNumber, atLeast(0), atMost(MAX_SHUFFLE_SEED)),
      "Required with sort shuffle; the same seed gives the same order, a new one reshuffles"
    )
  ),
  createdAfter: Schema.optionalKey(described(Schema.Finite, "Unix ms")),
  createdBefore: Schema.optionalKey(described(Schema.Finite, "Unix ms")),
  date: Schema.optionalKey(
    filledDescribed(
      'When cards were saved, in English words, instead of createdAfter and createdBefore: "today", "last week", "june 2024", "2024-06-05" or "june 2024 to august 2024". Send timeZone with it'
    )
  ),
  timeZone: Schema.optionalKey(
    filledDescribed(
      "The person's IANA time zone, such as Europe/Paris, for date; UTC without it. Without a date, it also reads one at the start or end of q"
    )
  ),
  style: Schema.optionalKey(
    Schema.Array(Schema.Literals(VISUAL_STYLE_TAXONOMY)).check(
      Schema.isMaxLength(MAX_VISUAL_FILTERS)
    )
  ),
  hue: Schema.optionalKey(
    Schema.Array(Schema.Literals(COLOR_HUE_BUCKETS)).check(
      Schema.isMaxLength(MAX_VISUAL_FILTERS)
    )
  ),
  hex: Schema.optionalKey(
    described(
      Schema.Array(nonEmptyString).check(
        Schema.isMaxLength(MAX_VISUAL_FILTERS)
      ),
      "Exact colors such as #112233"
    )
  ),
  include: Schema.optionalKey(
    described(
      Schema.Array(Schema.Literals(CARD_LIST_INCLUDES)),
      "Extra field sets. Defaults to content and metadata so items are full cards; content is always included."
    )
  ),
} satisfies Record<CardListParam, Schema.Top>;
export const cardFiltersSchema = Schema.Struct(cardFiltersShape);
export const cardIdSchema = Schema.Struct({ cardId: idSchema });
export const noArguments = Schema.Struct({}).check(
  Schema.makeFilter((value: object) => {
    if (typeof value !== "object" || Array.isArray(value)) {
      return "Arguments must be an object";
    }
    const keys = Object.keys(value);
    return (
      keys.length === 0 ||
      `Unknown argument${keys.length === 1 ? "" : "s"} ${keys.map((key) => `\`${key}\``).join(", ")}; this tool takes none`
    );
  })
);

type BodyFields<Id extends PublicApiBodyOperationId> =
  (typeof PUBLIC_API_BODIES)[Id]["fields"];

/** The issues a body's own decode finds at its root: its rules across fields. */
const crossFieldIssues = (
  operationId: PublicApiBodyOperationId,
  value: Record<string, unknown>
): string[] => {
  const fields = Object.keys(PUBLIC_API_BODIES[operationId].fields);
  const decoded = Schema.decodeUnknownExit(
    PUBLIC_API_BODIES[operationId] as unknown as Schema.Decoder<unknown>
  )(
    Object.fromEntries(
      Object.entries(value).filter(([key]) => fields.includes(key))
    ),
    { errors: "all" }
  );
  if (Exit.isSuccess(decoded)) {
    return [];
  }
  const failure = Exit.findErrorOption(decoded);
  if (failure._tag === "None") {
    return [];
  }
  return leaves(failure.value.issue)
    .filter((leaf) => leaf._tag !== "Pointer")
    .map(leafMessage);
};

/**
 * A tool whose arguments are an operation's path parameters and its body's
 * fields, as the API declares them (`PUBLIC_API_BODIES`): the body's own
 * checks, such as a smart folder needing its query, run on the tool's
 * arguments too. `extra` adds arguments (path parameters, `confirm`), or
 * narrows a field the tool checks before it calls the API.
 */
export const bodyToolSchema = <
  Id extends PublicApiBodyOperationId,
  Extra extends Schema.Struct.Fields = Record<never, never>,
>(
  operationId: Id,
  extra: Extra = {} as Extra
) => {
  const fields = {
    ...PUBLIC_API_BODIES[operationId].fields,
    ...extra,
  } as Omit<BodyFields<Id>, keyof Extra> & Extra;
  const body = PUBLIC_API_BODIES[operationId] as unknown as Schema.Top;
  const rules = body.ast.checks ?? [];
  if (rules.length === 0) {
    return Schema.Struct(fields);
  }
  return Schema.Struct(fields).check(
    Schema.makeFilter((value: Record<string, unknown>) => {
      const issues = crossFieldIssues(operationId, value);
      return issues.length === 0 ? true : issues;
    })
  );
};

/** The body fields of a tool's arguments, for the operation it calls. */
export const bodyOf = (
  operationId: PublicApiBodyOperationId,
  input: Record<string, unknown>
): Record<string, unknown> => {
  const fields = Object.keys(PUBLIC_API_BODIES[operationId].fields);
  return Object.fromEntries(
    Object.entries(input).filter(
      ([key, value]) => fields.includes(key) && value !== undefined
    )
  );
};

export const paletteColorsSchema = Schema.Array(nonEmptyString).check(
  Schema.isMinLength(1, { message: "must name at least one color" }),
  Schema.isMaxLength(MAX_PALETTE_COLORS, {
    message: `must name at most ${MAX_PALETTE_COLORS} colors`,
  })
);

const stringOrNull = Schema.NullOr(Schema.String);

export const createCardSchema = Schema.Struct({
  cardType: Schema.optionalKey(cardTypeSchema),
  content: Schema.optionalKey(Schema.String),
  idempotencyKey: Schema.optionalKey(nonEmptyString),
  fileEtag: Schema.optionalKey(nonEmptyString),
  fileKey: Schema.optionalKey(nonEmptyString),
  fileName: Schema.optionalKey(nonEmptyString),
  fileSize: Schema.optionalKey(
    Schema.Finite.check(
      Schema.isGreaterThan(0, { message: "must be more than 0" })
    )
  ),
  mimeType: Schema.optionalKey(nonEmptyString),
  notes: Schema.optionalKey(stringOrNull),
  source: Schema.optionalKey(nonEmptyString),
  sourceTitle: Schema.optionalKey(Schema.String),
  sourceUrl: Schema.optionalKey(
    filled({ maxLength: MAX_SOURCE_URL_LENGTH }).check(
      Schema.isMaxLength(MAX_SOURCE_URL_LENGTH, {
        message: `must be at most ${MAX_SOURCE_URL_LENGTH} characters`,
      })
    )
  ),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  url: Schema.optionalKey(nonEmptyString),
}).check(
  Schema.makeFilter((value) => {
    if (value.fileKey) {
      const missing = [
        value.fileName ? null : "fileName",
        value.mimeType ? null : "mimeType",
      ].filter((name): name is string => name !== null);
      return missing.length === 0
        ? true
        : missing.map((name) => ({
            path: [name],
            issue: `\`${name}\` is required with \`fileKey\``,
          }));
    }
    if (
      (value.content === undefined && !value.url) ||
      (value.cardType !== "text" && !value.url && !value.content?.trim())
    ) {
      return {
        path: ["content"],
        issue: "Send `content`, `url` or `fileKey`",
      };
    }
    return true;
  })
);

export const UPDATE_CARD_FIELDS = [
  "content",
  "url",
  "notes",
  "tags",
  "metadataTitle",
  "removeAiTags",
  "addColors",
  "removeColors",
  "tasks",
] as const;
export const updateCardSchema = Schema.Struct({
  cardId: idSchema,
  content: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(nonEmptyString),
  notes: Schema.optionalKey(stringOrNull),
  tags: Schema.optionalKey(Schema.Array(Schema.String)),
  metadataTitle: Schema.optionalKey(
    described(stringOrNull, "Card title; null or blank clears it")
  ),
  removeAiTags: Schema.optionalKey(
    Schema.Array(nonEmptyString).check(
      Schema.isMinLength(1, { message: "must name at least one tag" })
    )
  ),
  addColors: Schema.optionalKey(
    described(
      paletteColorsSchema,
      `Palette cards only: hex codes to add. A palette holds up to ${MAX_PALETTE_COLORS} colors.`
    )
  ),
  removeColors: Schema.optionalKey(
    described(
      paletteColorsSchema,
      "Palette cards only: hex codes to remove. A palette keeps at least one color."
    )
  ),
  tasks: Schema.optionalKey(
    described(
      Schema.Array(
        Schema.Struct({
          checked: Schema.Boolean,
          line: Schema.optionalKey(Schema.Int),
          text: nonEmptyString,
        })
      ).check(
        Schema.isMinLength(1, { message: "must name at least one task" })
      ),
      "Text cards only: checklist items to tick (checked: true) or untick, by their text. line (from 0) tells apart items with the same text."
    )
  ),
}).check(
  Schema.makeFilter(
    (value) =>
      UPDATE_CARD_FIELDS.some((field) => value[field] !== undefined) || {
        path: ["content"],
        issue: `Send at least one of ${UPDATE_CARD_FIELDS.map((field) => `\`${field}\``).join(", ")}`,
      }
  )
);

export const bulkCardsSchema = Schema.Struct({
  operation: Schema.Literals(BULK_CARD_OPERATIONS),
  idempotencyKey: Schema.optionalKey(nonEmptyString),
  items: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)).check(
    Schema.isMinLength(1, { message: "must hold at least one item" }),
    Schema.isMaxLength(PUBLIC_API_MAX_BULK_ITEMS, {
      message: `must hold at most ${PUBLIC_API_MAX_BULK_ITEMS} items`,
    })
  ),
  confirm: Schema.optionalKey(confirmSchema),
}).check(
  Schema.makeFilter(
    (value) =>
      value.operation !== "delete" ||
      value.confirm === true || {
        path: ["confirm"],
        issue: "confirm must be true for delete batches",
      }
  )
);
