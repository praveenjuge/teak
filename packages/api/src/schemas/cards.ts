import {
  MAX_SOURCE_TITLE_LENGTH,
  MAX_SOURCE_URL_LENGTH,
} from "@teak/shared/cards/cardSource";
import { MAX_CARD_TITLE_LENGTH } from "@teak/shared/constants";
import { MAX_FOLDERS_PER_CARD } from "@teak/shared/cards/folders";
import { MAX_HIGHLIGHTS_PER_CARD } from "@teak/shared/highlights/constants";
import { MAX_PINNED_CARDS } from "@teak/shared/cards/pins";
import { PUBLIC_API_MAX_BULK_ITEMS } from "@teak/shared/service/publicApiLimits";
import {
  CARD_TAG_ERROR_MESSAGES,
  MAX_TAG_NAME_LENGTH,
} from "@teak/shared/cards/tags";
import { MAX_PALETTE_COLORS } from "@teak/shared/utils/colorUtils";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Schema } from "effect";
import {
  BULK_CARD_OPERATIONS,
  CARD_CONTENT_KINDS,
  PUBLIC_API_CARD_TYPES,
  SEARCH_MODES,
} from "../contract";
import {
  intersect,
  isProcessing,
  looseStruct,
  strictStruct,
  Url,
} from "../schema";

const text = () => Schema.NullOr(Schema.String);
const count = () => Schema.NullOr(Schema.Finite);
const size = () =>
  Schema.Struct({ width: Schema.Finite, height: Schema.Finite });
/** Any JSON object: fields that grow without notice. */
export const anyObject = () => looseStruct({});

export const CardLinkRef = Schema.Struct({
  id: Schema.String,
  missing: Schema.Boolean.annotate({
    description: "True when the linked card is in Trash, deleted or not yours.",
  }),
  title: text(),
  type: text(),
}).annotate({ identifier: "CardLinkRef" });

/** Every field a card can carry, in the order the document lists them. */
const cardFields = {
  aiSummary: text(),
  aiTags: Schema.Array(Schema.String),
  aiTranscript: text().annotate({
    description:
      "What is said in the card: an audio or video file's transcript, a Vimeo video's captions, or a podcast episode's transcript.",
  }),
  appUrl: Url,
  archive: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["full", "text_only"]),
      bytes: Schema.Finite,
      capturedAt: Schema.Finite,
    })
  ).annotate({
    description:
      "A link's saved copy of its page, which Teak keeps privately and opens when the original is gone: `full` (text, styles and images, up to 20 MB) or `text_only` (the page was too large), its size in bytes and when it was taken. Null until the copy is saved, and for other cards. The copy itself stays in the app.",
  }),
  article: Schema.NullOr(
    Schema.Struct({
      byline: Schema.optionalKey(text()),
      extractedAt: Schema.optionalKey(Schema.Finite),
      imageUrls: Schema.optionalKey(Schema.Array(Schema.String)),
      key: Schema.optionalKey(Schema.String),
      lang: Schema.optionalKey(text()),
      readingMinutes: Schema.Finite,
      textUrl: Schema.optionalKey(Schema.String),
      title: Schema.optionalKey(text()),
      truncated: Schema.optionalKey(Schema.Boolean),
      wordCount: Schema.Finite,
    })
  ).annotate({
    description:
      "A link's article, taken from its saved copy: its length in words and minutes to read, and its own title, byline and language when the page gave them. `truncated` is true when the article was cut short, and `extractedAt` is when Teak read it. `key` names this version of the article, as an anchored highlight's `articleKey` does. Single-card responses add `textUrl`, a signed link to the article as Markdown, and `imageUrls`, signed links to its images in order. Null for other cards, until the article is ready, and for pages that aren't articles. Read it with `GET /v1/cards/{cardId}/content?kind=article`.",
  }),
  aspectRatio: count().annotate({
    description:
      "The width over height of the image the card shows (a link's image or screenshot, or an image or video file), or null when Teak doesn't know it.",
  }),
  compactUrl: text().annotate({
    description:
      "256px rendition URL for small cards; present for image uploads.",
  }),
  content: Schema.String,
  highlightCount: Schema.Finite.annotate({
    description: `Passages highlighted in a link's article, up to ${MAX_HIGHLIGHTS_PER_CARD}; 0 for other cards. List them with \`GET /v1/cards/{cardId}/highlights\`.`,
  }),
  isDeleted: Schema.Boolean,
  metadataStatus: text(),
  processingStatus: Schema.NullOr(anyObject()).annotate({
    description:
      "Per-stage processing state (classify, categorize, metadata, renderables, screenshot, archive, article), or null once nothing is tracked. A card made from an uploaded file has no fileUrl until the file is checked and stored, about a second later. A file that can't be read leaves its stages failed with the error file_unreadable.",
  }),
  linkPreviewDescription: text(),
  linkFacts: Schema.Array(
    Schema.Struct({ label: Schema.String, value: Schema.String })
  ),
  linkPreviewTitle: text(),
  linkPreviewStatus: text().annotate({
    description:
      "Whether Teak could read the link's page: `success` or `error`, or null before it tried. The `linkPreview*` fields hold what a page gave when it last worked.",
  }),
  linkPreviewImageSize: Schema.NullOr(size()).annotate({
    description:
      "The width and height of the image `linkPreviewImageUrl` shows (the chosen image's when `thumbnailOverridden`), or null when Teak doesn't know them.",
  }),
  linkPdfUrl: text().annotate({
    description:
      "A PDF the link's page offers, such as a paper's full text, or null.",
  }),
  screenshotSize: Schema.NullOr(size()).annotate({
    description:
      "The width and height of the link's screenshot (`screenshotUrl`), or null.",
  }),
  screenshotLowDetail: Schema.Boolean.annotate({
    description:
      "True when the screenshot shows next to nothing, such as a blank page, so the apps show the link's text instead.",
  }),
  visualStyles: Schema.Array(Schema.String).annotate({
    description:
      "The styles Teak saw in an image or a link's picture, as the `style` filter names them.",
  }),
  colorHues: Schema.Array(Schema.String).annotate({
    description:
      "The color families a card's colors fall in, as the `hue` filter names them.",
  }),
  colorHexes: Schema.Array(Schema.String).annotate({
    description:
      "The card's colors as `#rrggbb`, as the `hex` filter matches them.",
  }),
  hasFileText: Schema.Boolean.annotate({
    description:
      "True when Teak read text from the card's file, such as a PDF's pages. Search matches it; read it with `GET /v1/cards/{cardId}/content?kind=document`.",
  }),
  fileTextLength: count().annotate({
    description:
      "How many characters of text Teak read from the card's file, or null.",
  }),
  hasOcrText: Schema.Boolean.annotate({
    description:
      "True when Teak read text in the card's image, which `text:` in `q` matches.",
  }),
  hasTranscript: Schema.Boolean.annotate({
    description:
      "True when the card has a transcript (`aiTranscript`), which lists leave out unless they ask for it.",
  }),
  linkCategory: text().annotate({
    description:
      "What a link is, such as `article`, `movie`, `product` or `game`, or null before Teak has read it. A plain string: new categories are added over time, so accept values you don't know.",
  }),
  linkPrice: Schema.NullOr(
    Schema.Struct({ amount: Schema.Finite, currency: text() })
  ).annotate({
    description:
      "A product link's price, read from the page: `amount` in the page's currency and `currency` as an ISO 4217 code, or null when the page didn't say which. Null for cards without a price. `price:` in `q` compares `amount`.",
  }),
  linkFaviconUrl: text(),
  fileWidth: count(),
  fileHeight: count(),
  audioWaveform: Schema.NullOr(
    Schema.Struct({
      grid: Schema.Array(Schema.Finite),
      detail: Schema.Array(Schema.Finite),
    })
  ).annotate({
    description:
      "Audio bar heights from 0 to 100: 45 for a grid card and 200 for a player. Null for other cards and audio saved before waveforms.",
  }),
  videoScrub: Schema.NullOr(
    Schema.Struct({
      url: Schema.String,
      frames: Schema.Finite,
      frameWidth: Schema.Finite,
      frameHeight: Schema.Finite,
    })
  ).annotate({
    description:
      "A horizontal JPEG strip of evenly spaced video frames for hover previews, `frames * frameWidth` wide. The URL is signed and expires. Null for other cards and videos saved before scrub strips.",
  }),
  colors: Schema.Array(
    Schema.Struct({
      hex: Schema.String,
      name: Schema.optionalKey(Schema.String),
    })
  ),
  createdAt: Schema.Finite,
  detailUrl: text(),
  fileDuration: count().annotate({
    description: "An audio or video file's length in seconds, or null.",
  }),
  fileExtension: text(),
  fileKind: text(),
  fileLanguage: text(),
  fileName: text(),
  filePreview: Schema.NullOr(anyObject()),
  fileSize: count(),
  fileUrl: text(),
  id: Schema.String,
  imageExif: Schema.NullOr(
    Schema.Struct({
      exposureTime: Schema.optionalKey(Schema.Finite),
      fNumber: Schema.optionalKey(Schema.Finite),
      focalLength: Schema.optionalKey(Schema.Finite),
      iso: Schema.optionalKey(Schema.Finite),
      latitude: Schema.optionalKey(Schema.Finite),
      longitude: Schema.optionalKey(Schema.Finite),
      make: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.String),
      takenAtClock: Schema.optionalKey(Schema.Finite),
      takenAtOffset: Schema.optionalKey(Schema.Finite),
    })
  ).annotate({
    description:
      "What an image's camera recorded: `make`, `model`, `exposureTime` (seconds), `fNumber`, `focalLength` (mm), `iso`, `latitude` and `longitude`, `takenAtClock` (the camera's clock as Unix ms, read as UTC) and `takenAtOffset` (minutes east of UTC), each when present; null for other cards. Only on single-card responses.",
  }),
  archivedAt: count().annotate({
    description: "When the card was archived, or null when it isn't.",
  }),
  completedAt: count().annotate({
    description:
      "When the link was marked read, watched, bought or otherwise done (POST /v1/cards/{cardId}/done), or null when it isn't. `is:done` and `is:todo` in `q` filter on it.",
  }),
  goneAt: count().annotate({
    description:
      "When Teak marked the link's page gone from the web (it answered 404 or 410, or its domain no longer exists, on two checks at least a day apart), or null while it's there or unknown. Teak checks saved links in the background, about once a month each. `is:gone` in `q` filters on it. Read-only.",
  }),
  folderIds: Schema.Array(Schema.String).annotate({
    description: `Ids of the folders the card is in (at most ${MAX_FOLDERS_PER_CARD}).`,
  }),
  isArchived: Schema.Boolean.annotate({
    description:
      "Archived cards are hidden from the library and listings unless you ask for them with `archived`.",
  }),
  isFavorited: Schema.Boolean,
  isProcessing,
  isPinned: Schema.Boolean.annotate({
    description: `True while the card is pinned to the top of the library, at most ${MAX_PINNED_CARDS} cards. Archiving or trashing a card unpins it.`,
  }),
  isHidden: Schema.Boolean.annotate({
    description:
      "True when one of the card's tags is `secret` or `hidden` (any case). Hidden cards are left out of every list and search unless the search names one of those tags, as `q=#secret`, `q=tag:hidden` or `tag=secret`. Getting the card by id, `/v1/cards/changes` and exports still include it. Read-only: change the tags to change it.",
  }),
  linkPreviewImageUrl: text(),
  linkPreviewMedia: Schema.Array(
    Schema.Struct({
      type: Schema.Literals(["image", "video"]),
      url: Schema.String,
      contentType: Schema.optionalKey(Schema.String),
      width: Schema.optionalKey(Schema.Finite),
      height: Schema.optionalKey(Schema.Finite),
      posterUrl: Schema.optionalKey(Schema.String),
      posterContentType: Schema.optionalKey(Schema.String),
      posterWidth: Schema.optionalKey(Schema.Finite),
      posterHeight: Schema.optionalKey(Schema.Finite),
    })
  ),
  linkSiteName: text(),
  linkAuthor: text(),
  linkPublisher: text(),
  linkPublishedAt: text().annotate({
    description:
      "When the page says it was published, as an ISO time. Null when it gives none, or one before 1990 or more than 36 hours ahead.",
  }),
  metadataDescription: text(),
  metadataTitle: text(),
  metadataTitleEdited: Schema.Boolean.annotate({
    description:
      "True when `metadataTitle` was typed by someone, so a refreshed link preview keeps it.",
  }),
  mimeType: text(),
  notes: text(),
  placeholderUrl: text().annotate({
    description:
      "48px loading-placeholder rendition URL; present for image uploads.",
  }),
  previewText: text().annotate({
    description:
      "The start of the card's text (an audio card's transcript), up to 280 characters, or null when it has none.",
  }),
  savedAt: Schema.Finite.annotate({
    description:
      "When the card was last saved. It starts equal to `createdAt` and moves to the time of the save when you save the same link again (POST /v1/cards answers `resaved: true`). `sort=newest` and `sort=oldest` order by it. `createdAt` stays the date the card was first saved.",
  }),
  screenshotUrl: text(),
  sourceTitle: text().annotate({
    description:
      "The title of the page the card was saved from, beside `sourceUrl`.",
  }),
  sourceUrl: text().annotate({
    description:
      "The page the card was saved from, such as the page a quote was selected on. Set when the card is created; `site:` matches its host when the card has no `url`. Not the same as `source`, the free label sent at create.",
  }),
  tags: Schema.Array(Schema.String),
  thumbnailOverridden: Schema.Boolean.annotate({
    description:
      "True when linkPreviewImageUrl is an image chosen for this link (PUT /v1/cards/{cardId}/thumbnail) rather than the one Teak found.",
  }),
  thumbnailUrl: text(),
  title: Schema.String.annotate({
    description:
      "The title Teak shows for the card: the one you gave it, the link's page title, the file name, the link's site, then the first line of its text.",
  }),
  type: Schema.String,
  updatedAt: Schema.Finite,
  url: text(),
  links: Schema.Array(CardLinkRef).annotate({
    description:
      "Cards this card links to with `[[Title|teak:<id>]]`, in the order they appear in `content`, at most 100. A link to a card in Trash, a deleted card or another account's card is `missing`, with a null `title` and `type`. Only on single-card responses: lists and the changes feed leave it out.",
  }),
  linksTruncated: Schema.Boolean.annotate({
    description: "True when the card has more than 100 links.",
  }),
  backlinks: Schema.Array(CardLinkRef).annotate({
    description:
      "Your cards that link to this card, most recently updated first, at most 100; cards in Trash and hidden cards are left out. Only on single-card responses.",
  }),
  backlinksTruncated: Schema.Boolean.annotate({
    description: "True when more than 100 cards link to this card.",
  }),
};

type CardField = keyof typeof cardFields;

type CardShape<Field extends CardField, Required extends Field> = {
  [Key in Field]: Key extends Required
    ? (typeof cardFields)[Key]
    : Schema.optionalKey<(typeof cardFields)[Key]>;
};

/** The fields named in `fields`, required where `required` names them. */
const cardObject = <
  const Field extends CardField,
  const Required extends Field,
>(
  fields: readonly Field[],
  required: readonly Required[]
) =>
  Object.fromEntries(
    fields.map((field) => [
      field,
      (required as readonly Field[]).includes(field)
        ? cardFields[field]
        : Schema.optionalKey(cardFields[field]),
    ])
  ) as CardShape<Field, Required>;

export const Card = Schema.Struct(
  cardObject(Object.keys(cardFields) as CardField[], [
    "aiTags",
    "appUrl",
    "compactUrl",
    "content",
    "createdAt",
    "id",
    "isArchived",
    "isFavorited",
    "placeholderUrl",
    "tags",
    "title",
    "type",
    "updatedAt",
  ])
).annotate({ identifier: "Card" });

export const LIST_CARD_FIELDS = [
  "aiSummary",
  "aiTags",
  "aiTranscript",
  "appUrl",
  "archive",
  "article",
  "aspectRatio",
  "highlightCount",
  "compactUrl",
  "content",
  "colors",
  "createdAt",
  "detailUrl",
  "fileDuration",
  "fileName",
  "fileSize",
  "fileTextLength",
  "hasFileText",
  "hasOcrText",
  "hasTranscript",
  "mimeType",
  "fileExtension",
  "fileKind",
  "fileLanguage",
  "filePreview",
  "fileHeight",
  "fileWidth",
  "audioWaveform",
  "videoScrub",
  "fileUrl",
  "id",
  "isDeleted",
  "isArchived",
  "completedAt",
  "goneAt",
  "folderIds",
  "isFavorited",
  "isPinned",
  "isProcessing",
  "isHidden",
  "linkPreviewImageUrl",
  "linkPreviewImageSize",
  "linkPreviewDescription",
  "linkFacts",
  "linkFaviconUrl",
  "linkPdfUrl",
  "linkPreviewStatus",
  "linkPreviewTitle",
  "linkCategory",
  "linkPrice",
  "linkPreviewMedia",
  "linkSiteName",
  "linkAuthor",
  "linkPublisher",
  "linkPublishedAt",
  "metadataDescription",
  "metadataTitle",
  "metadataTitleEdited",
  "notes",
  "placeholderUrl",
  "previewText",
  "metadataStatus",
  "processingStatus",
  "savedAt",
  "screenshotLowDetail",
  "screenshotSize",
  "screenshotUrl",
  "sourceTitle",
  "sourceUrl",
  "tags",
  "thumbnailOverridden",
  "thumbnailUrl",
  "title",
  "type",
  "updatedAt",
  "url",
  "colorHexes",
  "colorHues",
  "visualStyles",
] as const satisfies readonly CardField[];

export const CardListItem = Schema.Struct({
  ...cardObject(LIST_CARD_FIELDS, [
    "aiTags",
    "appUrl",
    "createdAt",
    "id",
    "isArchived",
    "isFavorited",
    "tags",
    "title",
    "type",
    "updatedAt",
  ]),
  contentIsExcerpt: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "The grid preview holds only the beginning of this card's content.",
    })
  ),
  matchedByMeaning: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "True on a search's card that matched by meaning only, not by its words. Left out on every other card.",
    })
  ),
  highlightMatch: Schema.optionalKey(
    Schema.Struct({
      field: Schema.Literals(["quote", "note"]),
      highlightId: Schema.String,
      matchEnd: Schema.Finite,
      matchStart: Schema.Finite,
      text: Schema.String,
    }).annotate({
      description:
        "On a keyword search's card, the first highlight whose passage (or else note) holds one of the search's words: an excerpt of about 160 characters around the word, with `…` where it was cut, and the word's UTF-16 offsets in it. Left out when no highlight matched.",
    })
  ),
}).annotate({ identifier: "CardListItem" });

export const CardPageInfo = Schema.Struct({
  hasMore: Schema.Boolean,
  nextCursor: text().annotate({
    description:
      "Opaque cursor for the next page, or null on the last page. Pages resume after the last item returned, so cards added or removed between requests never repeat or skip items. Pass it back unchanged with the same filters; an invalid cursor returns 400.",
  }),
}).annotate({ identifier: "CardPageInfo" });

/** Text values as the vault reads a list: trimmed, blanks and repeats out. */
const uniqueTrimmed = (values: readonly string[]) =>
  Array.from(new Set(values.map((value) => value.trim()).filter(Boolean)));

/** A tag: at most `MAX_TAG_NAME_LENGTH` characters once trimmed. */
const tag = Schema.String.check(
  Schema.makeFilter(
    (name) =>
      name.trim().length <= MAX_TAG_NAME_LENGTH
        ? undefined
        : CARD_TAG_ERROR_MESSAGES.TAG_TOO_LONG,
    { toJsonSchema: () => ({ maxLength: MAX_TAG_NAME_LENGTH }) }
  )
);

const tagList = () => Schema.Array(tag);

const PATCH_FIELDS =
  "content, url, metadataTitle, notes, tags, removeAiTags, addColors, removeColors, tasks, isArchived, folderIds";

export const MAX_TASK_EDITS = 100;

/** A task in a note to tick or untick. */
export const TaskEdit = Schema.Struct({
  checked: Schema.Boolean.annotate({
    description: "True ticks the task; false unticks it.",
  }),
  line: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description:
        "The line the task is on, counted from 0, to tell apart tasks with the same text. When it has moved, the nearest task with that text is used.",
    })
  ),
  text: Schema.String.annotate({
    description:
      "The task's text after its checkbox, as Markdown or as plain words. The first 200 characters are compared.",
  }),
});

/** A list of 1 to `MAX_PALETTE_COLORS` hex codes, counted as the vault reads it. */
const colorList = (name: string, description: string) => {
  const refusal = `\`${name}\` must be a list of 1 to ${MAX_PALETTE_COLORS} hex codes`;
  return Schema.optionalKey(
    Schema.Array(Schema.String)
      .annotate({ description, refusal })
      .check(
        Schema.makeFilter(
          (colors) => {
            const count = uniqueTrimmed(colors).length;
            return count >= 1 && count <= MAX_PALETTE_COLORS
              ? undefined
              : refusal;
          },
          {
            toJsonSchema: () => ({
              minItems: 1,
              maxItems: MAX_PALETTE_COLORS,
            }),
          }
        )
      )
  );
};

/**
 * A card type as `createCard` reads it: trimmed, blank as none, else one of
 * `PUBLIC_API_CARD_TYPES`. Clients and the docs see the list.
 */
const cardTypeText = Schema.String.check(
  Schema.makeFilter(
    (type) => {
      const trimmed = type.trim();
      return !trimmed ||
        (PUBLIC_API_CARD_TYPES as readonly string[]).includes(trimmed)
        ? undefined
        : `\`cardType\` must be one of: ${PUBLIC_API_CARD_TYPES.join(", ")}`;
    },
    { toJsonSchema: () => ({ enum: [...PUBLIC_API_CARD_TYPES] }) }
  )
) as unknown as Schema.Literals<typeof PUBLIC_API_CARD_TYPES>;

const FileFacts = strictStruct({
  duration: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
  ),
  height: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
  ),
  recordingTimestamp: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
  ),
  width: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
  ),
}).annotate({
  description:
    "What the uploader measured in the file, kept on an uploaded-file card: a video's or image's `width` and `height` in pixels, a recording's `duration` in seconds and when it was recorded (`recordingTimestamp`, Unix ms). Teak reads an image's own size and keeps that instead. Only with `fileKey`.",
});

/**
 * `fileFacts`, documented and typed as `FileFacts` but judged by the vault,
 * which reads them only with a `fileKey`.
 */
const fileFactsAnything = Schema.Any.check(
  Schema.makeFilter(() => undefined, {
    toJsonSchema: () => ({
      ...Schema.toJsonSchemaDocument(FileFacts).schema,
      additionalProperties: false,
    }),
  })
) as unknown as typeof FileFacts;

/** The longest `saveId` an upload's card may carry. */
export const MAX_UPLOAD_SAVE_ID_LENGTH = 100;

const SAVE_ID = `\`card.saveId\` must be 1 to ${MAX_UPLOAD_SAVE_ID_LENGTH} characters`;

/**
 * The card an upload becomes, sent before the file. Both request readers
 * use it, so its fields carry the words of each (`message`, `refusal`).
 */
export const UploadCard = strictStruct({
  saveId: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Your own ID for this save. Send the same one when you try the whole upload again: within 7 days it answers the same upload, or the card it already made, so a retry never makes a second card.",
      message: SAVE_ID,
    }).check(
      Schema.isMinLength(1, { message: SAVE_ID }),
      Schema.isMaxLength(MAX_UPLOAD_SAVE_ID_LENGTH, { message: SAVE_ID })
    )
  ),
  cardType: Schema.optionalKey(
    cardTypeText.annotate({
      description:
        "The type you expect. Left out, Teak reads it from the file's name and type.",
      message: "`card.cardType` must be a string",
    })
  ),
  content: Schema.optionalKey(
    Schema.String.annotate({ message: "`card.content` must be a string" })
  ),
  notes: Schema.optionalKey(
    text().annotate({ message: "`card.notes` must be a string or null" })
  ),
  tags: Schema.optionalKey(
    tagList().annotate({ message: "`card.tags` must be an array of strings" })
  ),
  fileFacts: Schema.optionalKey(fileFactsAnything),
}).annotate({
  identifier: "UploadCard",
  description:
    "The card to make from this file. With it, Teak makes the card itself as soon as the whole file is in, even if your app stops there, so you don't need POST /v1/cards. An empty object is enough.",
  message: "`card` must be an object",
  refusal: "`card` must be an object",
});

/** The card an upload that sent `card` became, in the answers that name it. */
export const uploadedCardFields = {
  appUrl: Schema.optionalKey(
    Url.annotate({ description: "The card in Teak. Comes with `cardId`." })
  ),
  cardId: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The card made from this file. Only for an upload that sent `card`; left out when the card isn't made yet.",
    })
  ),
};

export const CreateCardRequest = Schema.Struct({
  cardType: Schema.optionalKey(
    cardTypeText.annotate({
      refusal: "`cardType` must be a string",
      description:
        "Optional explicit card type. Text content is stored as raw Markdown without normalization. When omitted, Teak keeps automatic URL, quote, and palette classification. Uploaded file types are inferred from fileName and mimeType. image, video, audio, and document need an uploaded file (fileKey); palette needs at least one readable color in content, notes, or tags.",
    })
  ),
  content: Schema.optionalKey(
    Schema.String.annotate({
      refusal: "`content` must be a string",
      description:
        "Card content. For text cards this is canonical raw Markdown, preserved exactly, with a maximum of 512 KiB measured in UTF-8 bytes.",
      examples: ["  # Draft\r\n\r\n- [ ] Keep spacing  \n"],
    })
  ),
  fileEtag: Schema.optionalKey(
    Schema.String.annotate({
      refusal: "`fileEtag` must be a string",
      description:
        "ETag returned by the completed upload PUT. Include it when creating an uploaded-file card so Teak can verify the exact stored object.",
      examples: ['"d41d8cd98f00b204e9800998ecf8427e"'],
    })
  ),
  fileFacts: Schema.optionalKey(fileFactsAnything),
  fileKey: Schema.optionalKey(
    Schema.String.annotate({ refusal: "`fileKey` must be a string" })
  ),
  fileName: Schema.optionalKey(
    Schema.String.annotate({ refusal: "`fileName` must be a string" })
  ),
  fileSize: Schema.optionalKey(
    Schema.Finite.annotate({ refusal: "`fileSize` must be a number" })
  ),
  mimeType: Schema.optionalKey(
    Schema.String.annotate({ refusal: "`mimeType` must be a string" })
  ),
  notes: Schema.optionalKey(
    text().annotate({ refusal: "`notes` must be a string or null" })
  ),
  pageSnapshotKey: Schema.optionalKey(
    Schema.String.annotate({
      refusal: "`pageSnapshotKey` must be a string",
      description:
        "From POST /v1/page-snapshots/upload: the page as the browser showed it, gzipped, which becomes the link's saved copy instead of the page Teak fetches. Only for links; a key that isn't one of your snapshot uploads is ignored, and the card is still saved. Not allowed with `fileKey`.",
    })
  ),
  source: Schema.optionalKey(
    Schema.String.annotate({
      refusal: "`source` must be a string",
      description:
        "A free label for what saved the card, kept in its metadata. To record the page a card came from, use `sourceUrl`.",
    })
  ),
  sourceTitle: Schema.optionalKey(
    Schema.String.annotate({
      refusal: "`sourceTitle` must be a string",
      description: `The title of the page in \`sourceUrl\`. Trimmed, and cut to ${MAX_SOURCE_TITLE_LENGTH} characters. Needs \`sourceUrl\`.`,
    })
  ),
  sourceUrl: Schema.optionalKey(
    Schema.String.annotate({
      refusal: "`sourceUrl` must be a string",
      description: `The page the card was saved from, such as the page a quote was selected on: an http or https URL of at most ${MAX_SOURCE_URL_LENGTH} characters. Unlike \`url\`, it never makes the card a link, and it isn't part of the duplicate check. Not allowed with \`fileKey\`.`,
      examples: ["https://example.com/essay"],
    })
  ),
  tags: Schema.optionalKey(
    tagList().annotate({ refusal: "`tags` must be an array of strings" })
  ),
  trashedDuplicate: Schema.optionalKey(
    Schema.Literals(["report", "restore"]).annotate({
      refusal: "`trashedDuplicate` must be `report` or `restore`",
      description:
        "For a link whose card is in Trash: `report` saves nothing and answers `status: inTrash` with that card's `cardId`; `restore` brings that card back to the top, answering `wasTrashed: true`. Left out, the link is saved as a new card. Not allowed with `fileKey`.",
    })
  ),
  url: Schema.optionalKey(
    Schema.String.annotate({ refusal: "`url` must be a string" })
  ),
}).annotate({
  identifier: "CreateCardRequest",
  refusal: "Body must be a JSON object",
  unknownKey: "Unknown field `{key}`",
});

export const CreateCardResponse = Schema.Struct({
  appUrl: Url,
  card: Schema.optionalKey(Card),
  cardId: Schema.String,
  resaved: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Present and true when the link was already in Teak: no card was made, and the card that has it moved to the top of `sort=newest` (its `savedAt` is now). `cardId` and `card` are that card. Tags, notes and content sent with the save were not applied; PATCH /v1/cards/{cardId} to add them.",
    })
  ),
  status: Schema.Literals(["created", "inTrash"]).annotate({
    description:
      "`created`, also for a re-save: check `resaved`. `inTrash` only with `trashedDuplicate: report`: nothing was saved, `cardId` is the card in Trash, and there is no `card`.",
  }),
  wasArchived: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Present and true when the re-saved card was archived; it is back in the library.",
    })
  ),
  wasTrashed: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description:
        "Present and true with `trashedDuplicate: restore` when the link's card came back from Trash.",
    })
  ),
}).annotate({ identifier: "CreateCardResponse" });

export const CreateUploadResponse = Schema.Struct({
  expiresIn: Schema.Finite,
  fileKey: Schema.String,
  maxFileSize: Schema.Finite,
  method: Schema.Literal("PUT"),
  uploadUrl: Url,
  ...uploadedCardFields,
}).annotate({ identifier: "CreateUploadResponse" });

const BULK_NEEDS = "Body must include a valid `operation` and `items`";

/**
 * A bulk item: an object, as clients see it and the docs say, but decoded
 * as anything, since the vault answers any other value with that item's
 * own error, not the request's.
 */
const bulkItem = Schema.Any.check(
  Schema.makeFilter(() => undefined, {
    toJsonSchema: () => ({ type: "object" }),
  })
) as unknown as ReturnType<typeof anyObject>;

export const BulkCardsRequest = Schema.Struct({
  items: Schema.Array(bulkItem)
    .annotate({
      refusal: BULK_NEEDS,
      description: `Up to ${PUBLIC_API_MAX_BULK_ITEMS} items. \`create\` items take content, url, notes, tags, cardType, pageSnapshotKey, sourceUrl and sourceTitle; \`update\` items take cardId plus content, url, notes or tags; \`favorite\` items take cardId and isFavorited. \`delete\`, \`restore\`, \`archive\` and \`unarchive\` items take cardId. \`addTags\` and \`removeTags\` items take cardId and tags (up to 20, each at most ${MAX_TAG_NAME_LENGTH} characters); tags are matched ignoring case, and removeTags also clears tags Teak added. \`addToFolder\` and \`removeFromFolder\` items take cardId and folderId, a manual folder's ID; \`moveToFolder\` items take cardId, folderId and an optional fromFolderId, and leave the card in that folder and out of fromFolderId, or out of every other folder when fromFolderId is left out. Repeating an operation on a card already in that state succeeds without changing it.`,
    })
    .check(
      Schema.isMinLength(1, {
        message: "`items` must include at least one item",
      }),
      Schema.isMaxLength(PUBLIC_API_MAX_BULK_ITEMS, {
        message: `\`items\` must not exceed ${PUBLIC_API_MAX_BULK_ITEMS} entries per request`,
      })
    ),
  operation: Schema.Literals(BULK_CARD_OPERATIONS).annotate({
    refusal: BULK_NEEDS,
    bodyReading: { trim: true },
  }),
})
  .annotate({
    description:
      "Bulk operations do not accept `permanent`; permanently delete cards in Trash one at a time with DELETE /v1/cards/{cardId}?permanent=true.",
  })
  .annotate({
    identifier: "BulkCardsRequest",
    refusal: "Body must include `operation` and `items`",
    bodyReading: { excess: "ignore" },
  });

export const BulkCardsResponse = Schema.Struct({
  operation: Schema.Literals(BULK_CARD_OPERATIONS),
  results: Schema.Array(anyObject()).annotate({
    description:
      'One result per item, in order: { index, status: "success", cardId } or { index, status: "error", code, error }. A `create` item whose link was already in Teak adds `resaved: true` (and `wasArchived: true` when that card was archived): no card was made, and `cardId` is the existing card, moved to the top. The same link twice in one request makes one card, and the second item re-saves it. An item that fails changes nothing.',
  }),
  failedIds: Schema.Array(Schema.String).annotate({
    description:
      "The `cardId` of every item that failed, so a client can retry just those.",
  }),
  summary: Schema.Struct({
    failed: Schema.Finite,
    succeeded: Schema.Finite,
    total: Schema.Finite,
  }),
}).annotate({ identifier: "BulkCardsResponse" });

export const SearchUnderstood = Schema.Struct({
  words: Schema.Array(Schema.String).annotate({
    description: "The words left to search for",
  }),
  phrases: Schema.Array(Schema.String).annotate({
    description: "The quoted phrases, without their quotes",
  }),
  filters: Schema.Array(
    Schema.Struct({
      key: Schema.String.annotate({
        description:
          "What it filters by: a qualifier (`tag`, `type`, `is`, `site`, `folder`, `price`, `text`, `like`, `mood`), `words` for words left out, or `any` for a group such as `a OR b`. More may be added.",
      }),
      value: Schema.String,
      query: Schema.String.annotate({
        description: "The filter as `q` writes it, such as `-tag:old`",
      }),
      excluded: Schema.optionalKey(
        Schema.Literal(true).annotate({
          description: "The filter leaves these cards out",
        })
      ),
    })
  ),
  date: Schema.optionalKey(
    Schema.Struct({
      words: Schema.String.annotate({
        description: "The words it was read from, such as `last week`",
      }),
      label: Schema.String.annotate({
        description: "The date in English, such as `Last Week` or `Jun 2024`",
      }),
      start: Schema.Finite.annotate({
        description: "Cards saved at or after this (Unix ms)",
      }),
      end: Schema.Finite.annotate({
        description: "Cards saved before this (Unix ms)",
      }),
    })
  ),
}).annotate({
  identifier: "SearchUnderstood",
  description:
    "With `q` or `date`: how Teak read the search, ready to show as filters.",
});
export type SearchUnderstood = typeof SearchUnderstood.Type;

export const CardsPageResponse = Schema.Struct({
  items: Schema.Array(CardListItem),
  pageInfo: CardPageInfo,
  similarity: Schema.optionalKey(
    Schema.Literals(["ok", "pending", "unavailable"]).annotate({
      description:
        "With `similarTo`, `like:` or `mood:`: `pending` while the card is still being read (try again in a moment), `unavailable` for a card in Trash or not found.",
    })
  ),
  searchMode: Schema.optionalKey(
    Schema.Literals(SEARCH_MODES).annotate({
      description:
        "With `q`: how the search found cards. `keyword` when meaning search was not used: `mode=keyword`, no words to search by meaning, or the meaning service was slow, down or rate-limited.",
    })
  ),
  relevanceRanked: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "With `q` and `sort=relevance`: whether the search's top results are ordered by how well they match. `false` when scoring was slow, failed, rate-limited, or AI is turned off for the account; the results then keep the search order.",
    })
  ),
  understood: Schema.optionalKey(SearchUnderstood),
  didYouMean: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "On a search's first page, when no card holds all its words: the same search with misspelled words corrected from the person's own library. Only a search that finds cards is suggested.",
    })
  ),
}).annotate({ identifier: "CardsPageResponse" });

export const RevisitDeck = Schema.Struct({
  items: Schema.Array(CardListItem),
  hasMore: Schema.Boolean.annotate({
    description: "Whether the view has cards left to deal after these",
  }),
});

export const CardChangesResponse = Schema.Struct({
  deletedIds: Schema.Array(Schema.String).annotate({
    description:
      "Cards moved to Trash or permanently deleted since `since`. Permanent deletions are reported for 90 days.",
  }),
  items: Schema.Array(Card),
  pageInfo: CardPageInfo,
}).annotate({ identifier: "CardChangesResponse" });

export const UpdateCardRequest = Schema.Struct({
  content: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "Replacement card content. Text-card Markdown is preserved exactly and is limited to 512 KiB measured in UTF-8 bytes.",
      examples: ["---\r\ntitle: Notes\r\n---\r\n\r\n# Heading  \r\n"],
      refusal: "`content` must be a string",
    })
  ),
  metadataTitle: Schema.optionalKey(
    text().annotate({
      description: `Replacement title. Whitespace is trimmed and a longer title is cut to ${MAX_CARD_TITLE_LENGTH} characters. Null or a blank string clears it.`,
      refusal: "`metadataTitle` must be a string or null",
    })
  ),
  isArchived: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "True archives the card (hides it from the library without deleting it); false returns it to the library.",
      refusal: "`isArchived` must be true or false",
    })
  ),
  folderIds: Schema.optionalKey(
    Schema.Array(Schema.String)
      .annotate({
        description: `Replaces the card's folders with these folder ids (at most ${MAX_FOLDERS_PER_CARD}). An empty list takes it out of every folder.`,
        refusal: "`folderIds` must be an array of folder ids",
      })
      .check(
        Schema.makeFilter((ids) =>
          ids.some((id) => id.trim().length > 64)
            ? "`folderIds` must be an array of folder ids"
            : undefined
        ),
        Schema.makeFilter(
          (ids) =>
            uniqueTrimmed(ids).length <= MAX_FOLDERS_PER_CARD
              ? undefined
              : `A card can be in at most ${MAX_FOLDERS_PER_CARD} folders`,
          { toJsonSchema: () => ({ maxItems: MAX_FOLDERS_PER_CARD }) }
        )
      )
  ),
  notes: Schema.optionalKey(
    text().annotate({ refusal: "`notes` must be a string or null" })
  ),
  removeAiTags: Schema.optionalKey(
    Schema.Array(Schema.String)
      .annotate({
        description:
          "AI tags to remove from the card. Tags Teak didn't add are ignored.",
        refusal: "`removeAiTags` must be a non-empty array of strings",
      })
      .check(
        Schema.makeFilter(
          (tags) =>
            uniqueTrimmed(tags).length > 0
              ? undefined
              : "`removeAiTags` must be a non-empty array of strings",
          { toJsonSchema: () => ({ minItems: 1 }) }
        )
      )
  ),
  addColors: colorList(
    "addColors",
    `Palette cards only. Hex codes to add, such as #FF5500 or f50. A color the palette has is skipped, and a palette holds up to ${MAX_PALETTE_COLORS} colors.`
  ),
  removeColors: colorList(
    "removeColors",
    "Palette cards only. Hex codes to remove; every copy of each goes, and colors the palette doesn't have are ignored. A palette keeps at least one color. Removes apply before addColors, so one request can swap a color."
  ),
  tasks: Schema.optionalKey(
    Schema.Array(TaskEdit)
      .annotate({
        description:
          "Text cards only. Tasks (`- [ ] …`) to tick or untick, in order, leaving the rest of the note as it is. A ticked task moves below the open ones in its list, as in Teak's apps. A task that is that way already is left alone; one the note doesn't have fails with 400. They apply after `content`.",
        refusal: `\`tasks\` must be a list of 1 to ${MAX_TASK_EDITS} \`{ text, checked, line? }\``,
      })
      .check(
        Schema.isMinLength(1, {
          message: `\`tasks\` must be a list of 1 to ${MAX_TASK_EDITS} \`{ text, checked, line? }\``,
        }),
        Schema.isMaxLength(MAX_TASK_EDITS, {
          message: `\`tasks\` must be a list of 1 to ${MAX_TASK_EDITS} \`{ text, checked, line? }\``,
        })
      )
  ),
  tags: Schema.optionalKey(
    tagList().annotate({
      description: "Replaces the card's own tags.",
      refusal: "`tags` must be an array of strings",
    })
  ),
  url: Schema.optionalKey(
    Schema.String.annotate({
      refusal: "`url` must be a non-empty string",
    }).check(
      Schema.makeFilter((url) =>
        url.trim() ? undefined : "`url` must be a non-empty string"
      ),
      Schema.makeFilter((url) =>
        isSafeExternalUrl(url.trim())
          ? undefined
          : "`url` must use the http or https scheme"
      )
    )
  ),
})
  .check(
    Schema.makeFilter((patch) =>
      Object.keys(patch).length > 0
        ? undefined
        : `Body must include at least one of ${PATCH_FIELDS}`
    )
  )
  .annotate({
    identifier: "UpdateCardRequest",
    refusal: "Body must be a JSON object",
    unknownKey: `Unknown field \`{key}\`; a card takes ${PATCH_FIELDS}`,
  });

export const PinnedCardsResponse = Schema.Struct({
  items: Schema.Array(CardListItem),
}).annotate({ identifier: "PinnedCardsResponse" });

export const ThumbnailChanged = intersect(
  Card,
  Schema.Struct({
    thumbnailChange: Schema.NullOr(
      Schema.Struct({
        changeId: Schema.String,
        undoUntil: Schema.Finite.annotate({ description: "Unix ms" }),
      })
    ).annotate({
      description:
        "The image change, for Teak's apps to undo with POST /v1/cards/{cardId}/thumbnail/undo until `undoUntil`; null when nothing changed.",
    }),
  })
).annotate({ identifier: "ThumbnailChanged" });

export const SavedPdf = Schema.Struct({
  cardId: Schema.String.annotate({
    description: "The document card holding the PDF",
  }),
  created: Schema.Boolean.annotate({
    description: "False when an earlier save already made the card",
  }),
}).annotate({ identifier: "SavedPdf" });

export const DuplicateCard = Schema.Struct({ cardId: text() });

export const CardText = Schema.Struct({
  cardId: Schema.String,
  kind: Schema.Literals([
    "document",
    "transcript",
    "content",
    "article",
  ]).annotate({
    description:
      "document: text extracted from the card's file (PDF, Word, PowerPoint, Excel, Numbers, text or code). transcript: the speech in its audio or video. content: a text or quote card's written text. article: a link's article from its saved copy, as Markdown whose images are signed URLs valid for 7 days; the default for a link that has one.",
  }),
  text: Schema.String,
  charCount: Schema.Finite.annotate({
    description: "Characters in the full stored text",
  }),
  truncated: Schema.Boolean.annotate({
    description:
      "True when text is not the document's whole text. Teak keeps the first 500 pages of a PDF and at most 524,288 characters; when the stored text can't be read, its first 32 KiB is returned and text is shorter than charCount",
  }),
});

export const RefreshQueued = Schema.Struct({
  cardId: Schema.String,
  requestedAt: Schema.Finite,
  status: Schema.Literal("queued"),
});

export const CardContentKind = Schema.Literals(CARD_CONTENT_KINDS);
