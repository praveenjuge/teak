/**
 * The JSON bodies public API operations read, declared once in Effect Schema
 * beside `PUBLIC_API_OPERATIONS` (`@teak/shared/publicApiContract`). The REST
 * handlers decode with them (`parsePublicApiBody`), and the OpenAPI document
 * and MCP tools are written from them. Descriptions are `description`
 * annotations, so they reach both.
 *
 * A schema accepts exactly what the API accepts. Rules a schema can't state
 * as JSON Schema (a folder name's length in characters, a tag's) run as
 * filters with the API's own words, and declare their limits to the JSON
 * Schema compiler.
 *
 * `createCard`, `updateCard` and `bulkCards` still parse by hand in the Core
 * Worker.
 */
import {
  explainInvalidFolderName,
  FOLDER_COLORS,
  MAX_FOLDER_AUTO_TAGS,
  MAX_FOLDER_CARD_IDS,
  MAX_FOLDER_NAME_LENGTH,
  MAX_FOLDER_RULES,
  MAX_SMART_FOLDER_QUERY_LENGTH,
} from "@teak/shared/folders";
import { PAGE_SNAPSHOT_MAX_BYTES } from "@teak/shared/pageArchive";
import { MAX_PINNED_CARDS } from "@teak/shared/pins";
import type { PublicApiOperationId } from "@teak/shared/publicApiContract";
import {
  explainInvalidTagName,
  explainInvalidTagSource,
  MAX_TAG_KEY_LENGTH,
  MAX_TAG_NAME_LENGTH,
} from "@teak/shared/tags";
import {
  THUMBNAIL_MAX_BYTES,
  THUMBNAIL_MIME_TYPES,
} from "@teak/shared/thumbnails";
import { Exit, Schema, type SchemaIssue, SchemaTransformation } from "effect";
import { leafMessage, leaves } from "./issues";
import { documented } from "./schema";

export const THUMBNAIL_TYPES_DESCRIPTION =
  "JPEG, PNG, WebP, GIF (its first frame) or AVIF. SVG and HEIC are refused.";

/** `` `name` `` for messages. */
const code = (name: string) => `\`${name}\``;

const listNames = (names: readonly string[]): string => {
  const quoted = names.map(code);
  return quoted.length <= 2
    ? quoted.join(" and ")
    : `${quoted.slice(0, -1).join(", ")} or ${quoted.at(-1)}`;
};

const string = (name: string, message = `${code(name)} must be a string`) =>
  Schema.String.annotate({ message });

/**
 * A trimmed string with at least one character. The document describes the
 * string a client sends, so `docs` go on that side.
 */
const filledString = (
  name: string,
  docs: { description?: string; keywords?: Record<string, unknown> } = {}
) =>
  string(name)
    .annotate(docs.description ? { description: docs.description } : {})
    .check(documented({ minLength: 1, ...docs.keywords }))
    .pipe(Schema.decodeTo(Schema.String, SchemaTransformation.trim()))
    .check(Schema.isMinLength(1, { message: `${code(name)} can't be blank` }));

/** A string a domain rule checks, with that rule's own words. */
const checkedString = (
  name: string,
  explain: (value: string) => string | null,
  limits: { maxLength: number; prefix?: boolean }
) =>
  string(name).check(
    Schema.makeFilter(
      (value: string) => {
        const reason = explain(value);
        if (!reason) {
          return true;
        }
        return limits.prefix ? `${code(name)}: ${reason}` : reason;
      },
      {
        // The rule counts characters its own way; the JSON Schema states
        // the limits it documents.
        toJsonSchema: () => ({ minLength: 1, maxLength: limits.maxLength }),
      }
    )
  );

const flag = (name: string) =>
  Schema.Boolean.annotate({ message: `${code(name)} must be true or false` });

/**
 * Trimmed, without blanks or repeats. The document describes the array a
 * client sends, so its limits and description go on that side (`docs`).
 */
const stringList = (
  name: string,
  noun: string,
  docs: { description?: string; keywords?: Record<string, unknown> } = {}
) => {
  const message = `${code(name)} must be an array of ${noun}`;
  const sent = Schema.Array(Schema.String.annotate({ message })).annotate({
    message,
    ...(docs.description ? { description: docs.description } : {}),
  });
  return (docs.keywords ? sent.check(documented(docs.keywords)) : sent).pipe(
    Schema.decodeTo(
      Schema.Array(Schema.String),
      SchemaTransformation.transform({
        decode: (values): readonly string[] => [
          ...new Set(values.map((value) => value.trim()).filter(Boolean)),
        ],
        encode: (values): readonly string[] => values,
      })
    )
  );
};

/** The fields of a manual folder's rules, for create and update. */
const folderRuleFields = {
  autoTags: Schema.optionalKey(
    stringList("autoTags", "strings", {
      description: `Tags every card that joins this manual folder gets, at most ${MAX_FOLDER_AUTO_TAGS}. An empty array clears them. Up to ${MAX_FOLDER_RULES} folders per account can have rules.`,
      keywords: { maxItems: MAX_FOLDER_AUTO_TAGS },
    }).check(
      Schema.isMaxLength(MAX_FOLDER_AUTO_TAGS, {
        message: `${code("autoTags")} must be an array of at most ${MAX_FOLDER_AUTO_TAGS} tags`,
      })
    )
  ),
  autoFileQuery: Schema.optionalKey(
    Schema.NullOr(
      Schema.String.check(
        Schema.makeFilter(() => true, {
          toJsonSchema: () => ({ maxLength: MAX_SMART_FOLDER_QUERY_LENGTH }),
        })
      )
    ).annotate({
      message: `${code("autoFileQuery")} must be a string or null`,
      description: `A search, with the qualifiers \`q\` accepts except \`like:\` and \`mood:\`, that files matching cards into this manual folder; at most ${MAX_SMART_FOLDER_QUERY_LENGTH} characters, or null to clear it.`,
    })
  ),
  autoFileEnabled: Schema.optionalKey(
    flag("autoFileEnabled").annotate({
      description: "False pauses the auto-file search without clearing it.",
    })
  ),
};

const folderName = checkedString("name", explainInvalidFolderName, {
  maxLength: MAX_FOLDER_NAME_LENGTH,
}).annotate({
  description: `1 to ${MAX_FOLDER_NAME_LENGTH} characters, unique per account ignoring case.`,
});

const folderColor = (message: string) =>
  Schema.Literals(FOLDER_COLORS).annotate({ message });

const COLOR_OR_NULL = `${code("color")} must be one of: ${FOLDER_COLORS.join(", ")}, or null`;

const folderKind = Schema.Literals(["manual", "smart"]).annotate({
  message: `${code("kind")} must be ${code("manual")} or ${code("smart")}`,
});

/** The documented limit only: the API checks a query's length itself. */
const folderQuery = string("query").check(
  Schema.makeFilter(() => true, {
    toJsonSchema: () => ({ maxLength: MAX_SMART_FOLDER_QUERY_LENGTH }),
  })
);

const NOT_AN_OBJECT = "Body must be a JSON object";

/**
 * A body: a JSON object of these fields and no others. `identifier` names
 * the ones the OpenAPI document lists under `components.schemas`.
 */
const body = <const Fields extends Schema.Struct.Fields>(
  fields: Fields,
  identifier?: string
) => Schema.Struct(fields).annotate({ identifier, message: NOT_AN_OBJECT });

const UPDATE_FOLDER_FIELDS = [
  "name",
  "color",
  "query",
  "autoTags",
  "autoFileQuery",
  "autoFileEnabled",
] as const;

const folderCards = body(
  {
    cardIds: stringList("cardIds", "card ids", {
      keywords: { minItems: 1, maxItems: MAX_FOLDER_CARD_IDS },
    }).check(
      Schema.makeFilter(
        (ids: readonly string[]) =>
          ids.every((id) => id.length <= 64) ||
          `${code("cardIds")} must contain card ids`
      ),
      Schema.isMinLength(1, {
        message: `${code("cardIds")} must be a non-empty array of card ids`,
      }),
      Schema.isMaxLength(MAX_FOLDER_CARD_IDS, {
        message: `${code("cardIds")} may name at most ${MAX_FOLDER_CARD_IDS} cards`,
      })
    ),
  },
  "FolderCardsRequest"
);

const tagSource = (name: string, description: string) =>
  checkedString(name, explainInvalidTagSource, {
    maxLength: MAX_TAG_KEY_LENGTH,
    prefix: true,
  }).annotate({ description });

const tagName = (name: string, description: string) =>
  checkedString(name, explainInvalidTagName, {
    maxLength: MAX_TAG_NAME_LENGTH,
    prefix: true,
  }).annotate({ description });

const size = (name: string) =>
  Schema.Number.annotate({ message: `${code(name)} must be a number` }).check(
    Schema.isFinite({ message: `${code(name)} must be a number` })
  );

const CARD_IDS = `${code("cardIds")} must be an array of card ids`;

const wholeBytes = `${code("bytes")} must be a positive whole number`;

export const PUBLIC_API_BODIES = {
  createUpload: body(
    {
      fileName: filledString("fileName"),
      fileSize: size("fileSize"),
      mimeType: filledString("mimeType"),
    },
    "CreateUploadRequest"
  ),
  createPageSnapshotUpload: body(
    {
      bytes: Schema.Number.annotate({ message: wholeBytes })
        .check(
          Schema.isFinite({ message: wholeBytes }),
          Schema.isInt({ message: wholeBytes }),
          Schema.isGreaterThan(0, { message: wholeBytes }),
          Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER, {
            message: wholeBytes,
          })
        )
        .annotate({
          description: `The gzipped page's exact size in bytes; at most ${PAGE_SNAPSHOT_MAX_BYTES} (20 MiB).`,
        }),
    },
    "CreatePageSnapshotUploadRequest"
  ),
  reorderPinnedCards: body(
    {
      cardIds: Schema.Array(
        Schema.String.annotate({ message: CARD_IDS }).check(
          Schema.isMinLength(1, { message: CARD_IDS })
        )
      )
        .annotate({ message: CARD_IDS })
        .check(
          Schema.isMaxLength(MAX_PINNED_CARDS, {
            message: `${code("cardIds")} may name at most ${MAX_PINNED_CARDS} cards`,
          })
        )
        .annotate({
          description: `Every pinned card's id exactly once, first to last. At most ${MAX_PINNED_CARDS}.`,
        }),
    },
    "PinOrderRequest"
  ),
  createThumbnailUpload: body({
    fileSize: size("fileSize").annotate({
      description: `Bytes; at most ${THUMBNAIL_MAX_BYTES} (20 MB).`,
    }),
    // The type is checked with the upload, which answers UNSUPPORTED_TYPE.
    mimeType: filledString("mimeType", {
      description: THUMBNAIL_TYPES_DESCRIPTION,
      keywords: { enum: [...THUMBNAIL_MIME_TYPES] },
    }),
  }),
  setCardThumbnail: body({
    fileKey: filledString("fileKey", {
      description:
        "From POST /v1/cards/{cardId}/thumbnail/upload, for this card",
    }),
  }),
  setCardFavorite: body(
    { isFavorited: flag("isFavorited") },
    "FavoriteRequest"
  ),
  setCardPinned: body({ isPinned: flag("isPinned") }, "PinRequest"),
  renameTag: body({
    from: tagSource("from", "The tag to rename, matched ignoring case."),
    to: tagName("to", "The new name, written exactly as given."),
  }),
  mergeTags: body({
    from: tagSource("from", "The tag to merge away, matched ignoring case."),
    into: tagName("into", "The tag to keep."),
  }),
  deleteTag: body({
    tag: tagSource("tag", "The tag to delete, matched ignoring case."),
  }),
  createFolder: body({
    name: folderName,
    color: Schema.optionalKey(
      folderColor(
        `${code("color")} must be one of: ${FOLDER_COLORS.join(", ")}`
      ).annotate({ description: "A palette color." })
    ),
    kind: Schema.optionalKey(
      folderKind.annotate({
        description:
          "`smart` saves a search as a folder and needs `query`. Defaults to `manual`.",
      })
    ),
    query: Schema.optionalKey(
      folderQuery.annotate({
        description: `A smart folder's search, with the qualifiers \`q\` accepts; at most ${MAX_SMART_FOLDER_QUERY_LENGTH} characters. A \`folder:\` must name one of your manual folders.`,
      })
    ),
    ...folderRuleFields,
  })
    .check(
      Schema.makeFilter((value) => {
        if (value.kind === "smart" && value.query === undefined) {
          return "A smart folder needs a `query`";
        }
        if (value.kind !== "smart" && value.query !== undefined) {
          return '`query` needs `kind: "smart"`';
        }
        return true;
      })
    )
    .annotate({ identifier: "FolderCreateRequest" }),
  updateFolder: body({
    name: Schema.optionalKey(folderName),
    color: Schema.optionalKey(
      Schema.NullOr(folderColor(COLOR_OR_NULL)).annotate({
        message: COLOR_OR_NULL,
        description: "A palette color, or null to clear it.",
      })
    ),
    query: Schema.optionalKey(
      folderQuery.annotate({
        description: `A smart folder's new search (at most ${MAX_SMART_FOLDER_QUERY_LENGTH} characters). Manual folders have none.`,
      })
    ),
    ...folderRuleFields,
  })
    .check(
      Schema.makeFilter(
        (value) =>
          UPDATE_FOLDER_FIELDS.some((field) => value[field] !== undefined) ||
          `Body must include ${listNames(UPDATE_FOLDER_FIELDS)}`,
        { toJsonSchema: () => ({ minProperties: 1 }) }
      )
    )
    .annotate({ identifier: "FolderUpdateRequest" }),
  addCardsToFolder: folderCards,
  removeCardsFromFolder: folderCards,
} as const satisfies Partial<
  Record<PublicApiOperationId, Schema.Decoder<unknown>>
>;

export type PublicApiBodyOperationId = keyof typeof PUBLIC_API_BODIES;
export type PublicApiBody<Id extends PublicApiBodyOperationId> =
  (typeof PUBLIC_API_BODIES)[Id]["Type"];
/** A body as the caller sends it, before trimming and de-duplication. */
export type PublicApiBodyInput<Id extends PublicApiBodyOperationId> =
  (typeof PUBLIC_API_BODIES)[Id]["Encoded"];

/** The field names a body takes. */
export const publicApiBodyFields = (
  operationId: PublicApiBodyOperationId
): readonly string[] => Object.keys(PUBLIC_API_BODIES[operationId].fields);

const explainIssue = (
  operationId: PublicApiBodyOperationId,
  issue: SchemaIssue.Issue
): string => {
  const all = leaves(issue);
  // A field the body doesn't take outranks what's wrong with the others.
  const excess = all.find(
    (leaf) => leaf._tag === "Pointer" && leaf.issue._tag === "UnexpectedKey"
  );
  if (excess) {
    return `Body may include only ${listNames(publicApiBodyFields(operationId))}`;
  }
  const first = all[0];
  if (!first) {
    return "Body is invalid";
  }
  if (
    first._tag === "Pointer" &&
    first.path.length === 1 &&
    first.issue._tag === "MissingKey"
  ) {
    return `Body must include ${code(String(first.path[0]))}`;
  }
  return leafMessage(first);
};

/**
 * A field set to `undefined` (only a JavaScript caller can send one) counts
 * as left out, as it would once sent as JSON.
 */
const withoutUndefined = (
  value: unknown,
  fields: readonly string[]
): unknown =>
  value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          ([name, field]) => field !== undefined || !fields.includes(name)
        )
      )
    : value;

/** Decodes an operation's JSON body: its value, or why it was refused. */
export const parsePublicApiBody = <Id extends PublicApiBodyOperationId>(
  operationId: Id,
  value: unknown
): { body: PublicApiBody<Id> } | { error: string } => {
  const decoded = Schema.decodeUnknownExit(
    PUBLIC_API_BODIES[operationId] as unknown as Schema.Decoder<
      PublicApiBody<Id>
    >
  )(withoutUndefined(value, publicApiBodyFields(operationId)), {
    errors: "all",
    onExcessProperty: "error",
  });
  if (Exit.isSuccess(decoded)) {
    return { body: decoded.value };
  }
  const error = Exit.findErrorOption(decoded);
  return {
    error:
      error._tag === "Some"
        ? explainIssue(operationId, error.value.issue)
        : "Body is invalid",
  };
};
