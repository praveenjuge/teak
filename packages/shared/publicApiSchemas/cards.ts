import { z } from "zod";
import { MAX_SOURCE_TITLE_LENGTH, MAX_SOURCE_URL_LENGTH } from "../cardSource";
import { MAX_CARD_TITLE_LENGTH } from "../cardTitle";
import { MAX_FOLDERS_PER_CARD } from "../folders";
import { MAX_HIGHLIGHTS_PER_CARD } from "../highlights/constants";
import { MAX_PINNED_CARDS } from "../pins";
import {
  BULK_CARD_OPERATIONS,
  CARD_CONTENT_KINDS,
  PUBLIC_API_CARD_TYPES,
  SEARCH_MODES,
} from "../publicApiContract";
import { PUBLIC_API_MAX_BULK_ITEMS } from "../publicApiLimits";
import { MAX_TAG_NAME_LENGTH } from "../tags";
import { MAX_PALETTE_COLORS } from "../utils/colorUtils";

// Cards as the public API answers them, and the card bodies the Core Worker
// still parses by hand (`createCard`, `updateCard`, `bulkCards`). The OpenAPI
// document is written from these (`publicApiOpenApi`).

const text = () => z.string().nullable();
const count = () => z.number().nullable();
const size = () => z.object({ width: z.number(), height: z.number() });
/** Any JSON object: fields that grow without notice. */
export const anyObject = () => z.looseObject({});

export const CardLinkRef = z.object({
  id: z.string(),
  missing: z
    .boolean()
    .describe("True when the linked card is in Trash, deleted or not yours."),
  title: text(),
  type: text(),
});

/** Every field a card can carry, in the order the document lists them. */
const cardFields = {
  aiSummary: text(),
  aiTags: z.array(z.string()),
  aiTranscript: text().describe(
    "What is said in the card: an audio or video file's transcript, a Vimeo video's captions, or a podcast episode's transcript."
  ),
  appUrl: z.url(),
  archive: z
    .object({
      kind: z.enum(["full", "text_only"]),
      bytes: z.number(),
      capturedAt: z.number(),
    })
    .nullable()
    .describe(
      "A link's saved copy of its page, which Teak keeps privately and opens when the original is gone: `full` (text, styles and images, up to 20 MB) or `text_only` (the page was too large), its size in bytes and when it was taken. Null until the copy is saved, and for other cards. The copy itself stays in the app."
    ),
  article: z
    .object({
      byline: text().optional(),
      extractedAt: z.number().optional(),
      imageUrls: z.array(z.string()).optional(),
      key: z.string().optional(),
      lang: text().optional(),
      readingMinutes: z.number(),
      textUrl: z.string().optional(),
      title: text().optional(),
      truncated: z.boolean().optional(),
      wordCount: z.number(),
    })
    .nullable()
    .describe(
      "A link's article, taken from its saved copy: its length in words and minutes to read, and its own title, byline and language when the page gave them. `truncated` is true when the article was cut short, and `extractedAt` is when Teak read it. `key` names this version of the article, as an anchored highlight's `articleKey` does. Single-card responses add `textUrl`, a signed link to the article as Markdown, and `imageUrls`, signed links to its images in order. Null for other cards, until the article is ready, and for pages that aren't articles. Read it with `GET /v1/cards/{cardId}/content?kind=article`."
    ),
  aspectRatio: count().describe(
    "The width over height of the image the card shows (a link's image or screenshot, or an image or video file), or null when Teak doesn't know it."
  ),
  compactUrl: text().describe(
    "256px rendition URL for small cards; present for image uploads."
  ),
  content: z.string(),
  highlightCount: z
    .number()
    .describe(
      `Passages highlighted in a link's article, up to ${MAX_HIGHLIGHTS_PER_CARD}; 0 for other cards. List them with \`GET /v1/cards/{cardId}/highlights\`.`
    ),
  isDeleted: z.boolean(),
  metadataStatus: text(),
  processingStatus: anyObject()
    .nullable()
    .describe(
      "Per-stage processing state (classify, categorize, metadata, renderables, screenshot, archive, article), or null once nothing is tracked."
    ),
  linkPreviewDescription: text(),
  linkFacts: z.array(z.object({ label: z.string(), value: z.string() })),
  linkPreviewTitle: text(),
  linkPreviewStatus: text().describe(
    "Whether Teak could read the link's page: `success` or `error`, or null before it tried. The `linkPreview*` fields hold what a page gave when it last worked."
  ),
  linkPreviewImageSize: size()
    .nullable()
    .describe(
      "The width and height of the image `linkPreviewImageUrl` shows (the chosen image's when `thumbnailOverridden`), or null when Teak doesn't know them."
    ),
  linkPdfUrl: text().describe(
    "A PDF the link's page offers, such as a paper's full text, or null."
  ),
  screenshotSize: size()
    .nullable()
    .describe(
      "The width and height of the link's screenshot (`screenshotUrl`), or null."
    ),
  screenshotLowDetail: z
    .boolean()
    .describe(
      "True when the screenshot shows next to nothing, such as a blank page, so the apps show the link's text instead."
    ),
  visualStyles: z
    .array(z.string())
    .describe(
      "The styles Teak saw in an image or a link's picture, as the `style` filter names them."
    ),
  colorHues: z
    .array(z.string())
    .describe(
      "The color families a card's colors fall in, as the `hue` filter names them."
    ),
  colorHexes: z
    .array(z.string())
    .describe(
      "The card's colors as `#rrggbb`, as the `hex` filter matches them."
    ),
  hasFileText: z
    .boolean()
    .describe(
      "True when Teak read text from the card's file, such as a PDF's pages. Search matches it; read it with `GET /v1/cards/{cardId}/content?kind=document`."
    ),
  fileTextLength: count().describe(
    "How many characters of text Teak read from the card's file, or null."
  ),
  hasOcrText: z
    .boolean()
    .describe(
      "True when Teak read text in the card's image, which `text:` in `q` matches."
    ),
  hasTranscript: z
    .boolean()
    .describe(
      "True when the card has a transcript (`aiTranscript`), which lists leave out unless they ask for it."
    ),
  linkCategory: text().describe(
    "What a link is, such as `article`, `movie`, `product` or `game`, or null before Teak has read it. A plain string: new categories are added over time, so accept values you don't know."
  ),
  linkPrice: z
    .object({ amount: z.number(), currency: text() })
    .nullable()
    .describe(
      "A product link's price, read from the page: `amount` in the page's currency and `currency` as an ISO 4217 code, or null when the page didn't say which. Null for cards without a price. `price:` in `q` compares `amount`."
    ),
  linkFaviconUrl: text(),
  fileWidth: count(),
  fileHeight: count(),
  audioWaveform: z
    .object({ grid: z.array(z.number()), detail: z.array(z.number()) })
    .nullable()
    .describe(
      "Audio bar heights from 0 to 100: 45 for a grid card and 200 for a player. Null for other cards and audio saved before waveforms."
    ),
  videoScrub: z
    .object({
      url: z.string(),
      frames: z.number(),
      frameWidth: z.number(),
      frameHeight: z.number(),
    })
    .nullable()
    .describe(
      "A horizontal JPEG strip of evenly spaced video frames for hover previews, `frames * frameWidth` wide. The URL is signed and expires. Null for other cards and videos saved before scrub strips."
    ),
  colors: z.array(z.object({ hex: z.string(), name: z.string().optional() })),
  createdAt: z.number(),
  detailUrl: text(),
  fileDuration: count().describe(
    "An audio or video file's length in seconds, or null."
  ),
  fileExtension: text(),
  fileKind: text(),
  fileLanguage: text(),
  fileName: text(),
  filePreview: anyObject().nullable(),
  fileSize: count(),
  fileUrl: text(),
  id: z.string(),
  imageExif: z
    .object({
      exposureTime: z.number().optional(),
      fNumber: z.number().optional(),
      focalLength: z.number().optional(),
      iso: z.number().optional(),
      latitude: z.number().optional(),
      longitude: z.number().optional(),
      make: z.string().optional(),
      model: z.string().optional(),
      takenAtClock: z.number().optional(),
      takenAtOffset: z.number().optional(),
    })
    .nullable()
    .describe(
      "What an image's camera recorded: `make`, `model`, `exposureTime` (seconds), `fNumber`, `focalLength` (mm), `iso`, `latitude` and `longitude`, `takenAtClock` (the camera's clock as Unix ms, read as UTC) and `takenAtOffset` (minutes east of UTC), each when present; null for other cards. Only on single-card responses."
    ),
  archivedAt: count().describe(
    "When the card was archived, or null when it isn't."
  ),
  completedAt: count().describe(
    "When the link was marked read, watched, bought or otherwise done (POST /v1/cards/{cardId}/done), or null when it isn't. `is:done` and `is:todo` in `q` filter on it."
  ),
  folderIds: z
    .array(z.string())
    .describe(
      `Ids of the folders the card is in (at most ${MAX_FOLDERS_PER_CARD}).`
    ),
  isArchived: z
    .boolean()
    .describe(
      "Archived cards are hidden from the library and listings unless you ask for them with `archived`."
    ),
  isFavorited: z.boolean(),
  isPinned: z
    .boolean()
    .describe(
      `True while the card is pinned to the top of the library, at most ${MAX_PINNED_CARDS} cards. Archiving or trashing a card unpins it.`
    ),
  isHidden: z
    .boolean()
    .describe(
      "True when one of the card's tags is `secret` or `hidden` (any case). Hidden cards are left out of every list and search unless the search names one of those tags, as `q=#secret`, `q=tag:hidden` or `tag=secret`. Getting the card by id, `/v1/cards/changes` and exports still include it. Read-only: change the tags to change it."
    ),
  linkPreviewImageUrl: text(),
  linkPreviewMedia: z.array(
    z.object({
      type: z.enum(["image", "video"]),
      url: z.string(),
      contentType: z.string().optional(),
      width: z.number().optional(),
      height: z.number().optional(),
      posterUrl: z.string().optional(),
      posterContentType: z.string().optional(),
      posterWidth: z.number().optional(),
      posterHeight: z.number().optional(),
    })
  ),
  linkSiteName: text(),
  linkAuthor: text(),
  linkPublisher: text(),
  linkPublishedAt: text().describe(
    "When the page says it was published, as an ISO time. Null when it gives none, or one before 1990 or more than 36 hours ahead."
  ),
  metadataDescription: text(),
  metadataTitle: text(),
  metadataTitleEdited: z
    .boolean()
    .describe(
      "True when `metadataTitle` was typed by someone, so a refreshed link preview keeps it."
    ),
  mimeType: text(),
  notes: text(),
  placeholderUrl: text().describe(
    "48px loading-placeholder rendition URL; present for image uploads."
  ),
  previewText: text().describe(
    "The start of the card's text (an audio card's transcript), up to 280 characters, or null when it has none."
  ),
  savedAt: z
    .number()
    .describe(
      "When the card was last saved. It starts equal to `createdAt` and moves to the time of the save when you save the same link again (POST /v1/cards answers `resaved: true`). `sort=newest` and `sort=oldest` order by it. `createdAt` stays the date the card was first saved."
    ),
  screenshotUrl: text(),
  sourceTitle: text().describe(
    "The title of the page the card was saved from, beside `sourceUrl`."
  ),
  sourceUrl: text().describe(
    "The page the card was saved from, such as the page a quote was selected on. Set when the card is created; `site:` matches its host when the card has no `url`. Not the same as `source`, the free label sent at create."
  ),
  tags: z.array(z.string()),
  thumbnailOverridden: z
    .boolean()
    .describe(
      "True when linkPreviewImageUrl is an image chosen for this link (PUT /v1/cards/{cardId}/thumbnail) rather than the one Teak found."
    ),
  thumbnailUrl: text(),
  title: z
    .string()
    .describe(
      "The title Teak shows for the card: the one you gave it, the link's page title, the file name, the link's site, then the first line of its text."
    ),
  type: z.string(),
  updatedAt: z.number(),
  url: text(),
  links: z
    .array(CardLinkRef)
    .describe(
      "Cards this card links to with `[[Title|teak:<id>]]`, in the order they appear in `content`, at most 100. A link to a card in Trash, a deleted card or another account's card is `missing`, with a null `title` and `type`. Only on single-card responses: lists and the changes feed leave it out."
    ),
  linksTruncated: z
    .boolean()
    .describe("True when the card has more than 100 links."),
  backlinks: z
    .array(CardLinkRef)
    .describe(
      "Your cards that link to this card, most recently updated first, at most 100; cards in Trash and hidden cards are left out. Only on single-card responses."
    ),
  backlinksTruncated: z
    .boolean()
    .describe("True when more than 100 cards link to this card."),
};

type CardField = keyof typeof cardFields;

type CardShape<Field extends CardField, Required extends Field> = {
  [Key in Field]: Key extends Required
    ? (typeof cardFields)[Key]
    : z.ZodOptional<(typeof cardFields)[Key]>;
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
        : cardFields[field].optional(),
    ])
  ) as CardShape<Field, Required>;

export const Card = z.object(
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
);

// The fields a card list returns, in the order the document lists them;
// a test checks them against serializeListCard.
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
  "folderIds",
  "isFavorited",
  "isPinned",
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

export const CardListItem = z.object({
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
  matchedByMeaning: z
    .boolean()
    .describe(
      "True on a search's card that matched by meaning only, not by its words. Only the Teak apps' library list (`GET /v1/cards/library`) sets it."
    )
    .optional(),
  highlightMatch: z
    .object({
      field: z.enum(["quote", "note"]),
      highlightId: z.string(),
      matchEnd: z.number(),
      matchStart: z.number(),
      text: z.string(),
    })
    .describe(
      "On a keyword search's card, the first highlight whose passage (or else note) holds one of the search's words: an excerpt of about 160 characters around the word, with `…` where it was cut, and the word's UTF-16 offsets in it. Left out when no highlight matched."
    )
    .optional(),
});

export const CardPageInfo = z.object({
  hasMore: z.boolean(),
  nextCursor: text().describe(
    "Opaque cursor for the next page, or null on the last page. Pages resume after the last item returned, so cards added or removed between requests never repeat or skip items. Pass it back unchanged with the same filters; an invalid cursor returns 400."
  ),
});

const tagList = () => z.array(z.string().max(MAX_TAG_NAME_LENGTH));

export const CreateCardRequest = z.object({
  cardType: z
    .enum(PUBLIC_API_CARD_TYPES)
    .describe(
      "Optional explicit card type. Text content is stored as raw Markdown without normalization. When omitted, Teak keeps automatic URL, quote, and palette classification. Uploaded file types are inferred from fileName and mimeType. image, video, audio, and document need an uploaded file (fileKey); palette needs at least one readable color in content, notes, or tags."
    )
    .optional(),
  content: z
    .string()
    .meta({
      description:
        "Card content. For text cards this is canonical raw Markdown, preserved exactly, with a maximum of 512 KiB measured in UTF-8 bytes.",
      example: "  # Draft\r\n\r\n- [ ] Keep spacing  \n",
    })
    .optional(),
  fileEtag: z
    .string()
    .meta({
      description:
        "ETag returned by the completed upload PUT. Include it when creating an uploaded-file card so Teak can verify the exact stored object.",
      example: '"d41d8cd98f00b204e9800998ecf8427e"',
    })
    .optional(),
  fileFacts: z
    .strictObject({
      duration: z.number().min(0).optional(),
      height: z.number().min(0).optional(),
      recordingTimestamp: z.number().min(0).optional(),
      width: z.number().min(0).optional(),
    })
    .describe(
      "What the uploader measured in the file, kept on an uploaded-file card: a video's or image's `width` and `height` in pixels, a recording's `duration` in seconds and when it was recorded (`recordingTimestamp`, Unix ms). Teak reads an image's own size and keeps that instead. Only with `fileKey`."
    )
    .optional(),
  fileKey: z.string().optional(),
  fileName: z.string().optional(),
  fileSize: z.number().optional(),
  mimeType: z.string().optional(),
  notes: text().optional(),
  pageSnapshotKey: z
    .string()
    .describe(
      "From POST /v1/page-snapshots/upload: the page as the browser showed it, gzipped, which becomes the link's saved copy instead of the page Teak fetches. Only for links; a key that isn't one of your snapshot uploads is ignored, and the card is still saved. Not allowed with `fileKey`."
    )
    .optional(),
  source: z
    .string()
    .describe(
      "A free label for what saved the card, kept in its metadata. To record the page a card came from, use `sourceUrl`."
    )
    .optional(),
  sourceTitle: z
    .string()
    .describe(
      `The title of the page in \`sourceUrl\`. Trimmed, and cut to ${MAX_SOURCE_TITLE_LENGTH} characters. Needs \`sourceUrl\`.`
    )
    .optional(),
  sourceUrl: z
    .string()
    .meta({
      description: `The page the card was saved from, such as the page a quote was selected on: an http or https URL of at most ${MAX_SOURCE_URL_LENGTH} characters. Unlike \`url\`, it never makes the card a link, and it isn't part of the duplicate check. Not allowed with \`fileKey\`.`,
      example: "https://example.com/essay",
    })
    .optional(),
  tags: tagList().optional(),
  trashedDuplicate: z
    .enum(["report", "restore"])
    .describe(
      "For a link whose card is in Trash: `report` saves nothing and answers `status: inTrash` with that card's `cardId`; `restore` brings that card back to the top, answering `wasTrashed: true`. Left out, the link is saved as a new card. Not allowed with `fileKey`."
    )
    .optional(),
  url: z.string().optional(),
});

export const CreateCardResponse = z.object({
  appUrl: z.url(),
  card: Card.optional(),
  cardId: z.string(),
  resaved: z
    .literal(true)
    .describe(
      "Present and true when the link was already in Teak: no card was made, and the card that has it moved to the top of `sort=newest` (its `savedAt` is now). `cardId` and `card` are that card. Tags, notes and content sent with the save were not applied; PATCH /v1/cards/{cardId} to add them."
    )
    .optional(),
  status: z
    .enum(["created", "inTrash"])
    .describe(
      "`created`, also for a re-save: check `resaved`. `inTrash` only with `trashedDuplicate: report`: nothing was saved, `cardId` is the card in Trash, and there is no `card`."
    ),
  wasArchived: z
    .literal(true)
    .describe(
      "Present and true when the re-saved card was archived; it is back in the library."
    )
    .optional(),
  wasTrashed: z
    .literal(true)
    .describe(
      "Present and true with `trashedDuplicate: restore` when the link's card came back from Trash."
    )
    .optional(),
});

export const CreateUploadResponse = z.object({
  expiresIn: z.number(),
  fileKey: z.string(),
  maxFileSize: z.number(),
  method: z.literal("PUT"),
  uploadUrl: z.url(),
});

export const BulkCardsRequest = z
  .object({
    items: z
      .array(anyObject())
      .max(PUBLIC_API_MAX_BULK_ITEMS)
      .describe(
        `Up to ${PUBLIC_API_MAX_BULK_ITEMS} items. \`create\` items take content, url, notes, tags, cardType, pageSnapshotKey, sourceUrl and sourceTitle; \`update\` items take cardId plus content, url, notes or tags; \`favorite\` items take cardId and isFavorited. \`delete\`, \`restore\`, \`archive\` and \`unarchive\` items take cardId. \`addTags\` and \`removeTags\` items take cardId and tags (up to 20, each at most ${MAX_TAG_NAME_LENGTH} characters); tags are matched ignoring case, and removeTags also clears tags Teak added. \`addToFolder\` and \`removeFromFolder\` items take cardId and folderId, a manual folder's ID; \`moveToFolder\` items take cardId, folderId and an optional fromFolderId, and leave the card in that folder and out of fromFolderId, or out of every other folder when fromFolderId is left out. Repeating an operation on a card already in that state succeeds without changing it.`
      ),
    operation: z.enum(BULK_CARD_OPERATIONS),
  })
  .describe(
    "Bulk operations do not accept `permanent`; permanently delete cards in Trash one at a time with DELETE /v1/cards/{cardId}?permanent=true."
  );

export const BulkCardsResponse = z.object({
  operation: z.enum(BULK_CARD_OPERATIONS),
  results: z
    .array(anyObject())
    .describe(
      'One result per item, in order: { index, status: "success", cardId } or { index, status: "error", code, error }. A `create` item whose link was already in Teak adds `resaved: true` (and `wasArchived: true` when that card was archived): no card was made, and `cardId` is the existing card, moved to the top. The same link twice in one request makes one card, and the second item re-saves it. An item that fails changes nothing.'
    ),
  failedIds: z
    .array(z.string())
    .describe(
      "The `cardId` of every item that failed, so a client can retry just those."
    ),
  summary: z.object({
    failed: z.number(),
    succeeded: z.number(),
    total: z.number(),
  }),
});

export const CardsPageResponse = z.object({
  items: z.array(CardListItem),
  pageInfo: CardPageInfo,
  similarity: z
    .enum(["ok", "pending", "unavailable"])
    .describe(
      "With `similarTo`, `like:` or `mood:`: `pending` while the card is still being read (try again in a moment), `unavailable` for a card in Trash or not found."
    )
    .optional(),
  searchMode: z
    .enum(SEARCH_MODES)
    .describe(
      "With `q`: how the search found cards. `keyword` when meaning search was not used: `mode=keyword`, no words to search by meaning, or the meaning service was slow, down or rate-limited."
    )
    .optional(),
  relevanceRanked: z
    .boolean()
    .describe(
      "With `q` and `sort=relevance`: whether the search's top results are ordered by how well they match. `false` when scoring was slow, failed, rate-limited, or AI is turned off for the account; the results then keep the search order."
    )
    .optional(),
});

export const CardChangesResponse = z.object({
  deletedIds: z
    .array(z.string())
    .describe(
      "Cards moved to Trash or permanently deleted since `since`. Permanent deletions are reported for 90 days."
    ),
  items: z.array(Card),
  pageInfo: CardPageInfo,
});

export const UpdateCardRequest = z.object({
  content: z
    .string()
    .meta({
      description:
        "Replacement card content. Text-card Markdown is preserved exactly and is limited to 512 KiB measured in UTF-8 bytes.",
      example: "---\r\ntitle: Notes\r\n---\r\n\r\n# Heading  \r\n",
    })
    .optional(),
  metadataTitle: text()
    .describe(
      `Replacement title. Whitespace is trimmed and a longer title is cut to ${MAX_CARD_TITLE_LENGTH} characters. Null or a blank string clears it.`
    )
    .optional(),
  isArchived: z
    .boolean()
    .describe(
      "True archives the card (hides it from the library without deleting it); false returns it to the library."
    )
    .optional(),
  folderIds: z
    .array(z.string())
    .max(MAX_FOLDERS_PER_CARD)
    .describe(
      `Replaces the card's folders with these folder ids (at most ${MAX_FOLDERS_PER_CARD}). An empty list takes it out of every folder.`
    )
    .optional(),
  notes: text().optional(),
  removeAiTags: z
    .array(z.string())
    .describe(
      "AI tags to remove from the card. Tags Teak didn't add are ignored."
    )
    .optional(),
  addColors: z
    .array(z.string())
    .min(1)
    .max(MAX_PALETTE_COLORS)
    .describe(
      `Palette cards only. Hex codes to add, such as #FF5500 or f50. A color the palette has is skipped, and a palette holds up to ${MAX_PALETTE_COLORS} colors.`
    )
    .optional(),
  removeColors: z
    .array(z.string())
    .min(1)
    .max(MAX_PALETTE_COLORS)
    .describe(
      "Palette cards only. Hex codes to remove; every copy of each goes, and colors the palette doesn't have are ignored. A palette keeps at least one color. Removes apply before addColors, so one request can swap a color."
    )
    .optional(),
  tags: tagList().describe("Replaces the card's own tags.").optional(),
  url: z.string().optional(),
});

export const PinnedCardsResponse = z.object({ items: z.array(CardListItem) });

export const ThumbnailChanged = z.intersection(
  Card,
  z.object({
    thumbnailChange: z
      .object({
        changeId: z.string(),
        undoUntil: z.number().describe("Unix ms"),
      })
      .nullable()
      .describe(
        "The image change, for Teak's apps to undo with POST /v1/cards/{cardId}/thumbnail/undo until `undoUntil`; null when nothing changed."
      ),
  })
);

export const SavedPdf = z.object({
  cardId: z.string().describe("The document card holding the PDF"),
  created: z
    .boolean()
    .describe("False when an earlier save already made the card"),
});

export const DuplicateCard = z.object({ cardId: text() });

export const CardText = z.object({
  cardId: z.string(),
  kind: z
    .enum(["document", "transcript", "content", "article"])
    .describe(
      "document: text extracted from the card's file (PDF, Word, PowerPoint, text or code). transcript: the speech in its audio or video. content: a text or quote card's written text. article: a link's article from its saved copy, as Markdown whose images are signed URLs valid for 7 days; the default for a link that has one."
    ),
  text: z.string(),
  charCount: z.number().describe("Characters in the full stored text"),
  truncated: z
    .boolean()
    .describe(
      "True when text is not the document's whole text. Teak keeps the first 500 pages of a PDF and at most 524,288 characters; when the stored text can't be read, its first 32 KiB is returned and text is shorter than charCount"
    ),
});

export const RefreshQueued = z.object({
  cardId: z.string(),
  requestedAt: z.number(),
  status: z.literal("queued"),
});

export const CardContentKind = z.enum(CARD_CONTENT_KINDS);
