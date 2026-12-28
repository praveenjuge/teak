import { MAX_PINNED_CARDS } from "@teak/shared/cards/pins";
import { PUBLIC_API_MAX_LIMIT } from "@teak/shared/service/publicApiLimits";
import { isSafeExternalUrl } from "@teak/shared/utils/safeUrl";
import { Schema } from "effect";
import { THUMBNAIL_TYPES_DESCRIPTION } from "../bodies";
import {
  ARCHIVED_FILTERS,
  CARD_CONTENT_KINDS,
  PUBLIC_API_CARD_SORTS,
  PUBLIC_API_CARD_TYPES,
  SEARCH_MODES,
  SEARCH_QUERY_HELP,
} from "../contract";
import { documented, Url } from "../schema";
import {
  BulkCardsRequest,
  BulkCardsResponse,
  Card,
  CardChangesResponse,
  CardsPageResponse,
  CardText,
  CreateCardRequest,
  CreateCardResponse,
  CreateUploadResponse,
  DuplicateCard,
  PinnedCardsResponse,
  RefreshQueued,
  SavedPdf,
  ThumbnailChanged,
  UpdateCardRequest,
} from "../schemas/cards";
import type { ApiOperations } from "./build";
import { pageLimit, refused, TEXT, UNIX_MS } from "./query";

const LIMIT_DESCRIPTION = `Page size, default 50. A whole number above ${PUBLIC_API_MAX_LIMIT} returns ${PUBLIC_API_MAX_LIMIT}; anything that isn't a whole number from 1 up is \`400 INVALID_INPUT\`.`;

const limit = () => pageLimit(LIMIT_DESCRIPTION);

const flag = (name: string, description?: string) =>
  Schema.optionalKey(
    Schema.Boolean.annotate({
      ...(description ? { description } : {}),
      message: refused(name, "must be `true` or `false`"),
    })
  );

const repeatable = (description: string) =>
  Schema.optionalKey(Schema.Array(Schema.String).annotate({ description }));

const ANY_VALUE = "Repeat to match any selected value within this filter.";

const thumbnailErrors = {
  400: `TYPE_MISMATCH: not a link card. UNSUPPORTED_TYPE: not an accepted image type (${THUMBNAIL_TYPES_DESCRIPTION}). INVALID_INPUT: the image couldn't be read, or is over 10,000 pixels on a side`,
  404: "The card, or the upload for it, was not found",
  409: "The card is in Trash",
  413: "FILE_TOO_LARGE: images must be under 20 MB",
  429: "RATE_LIMITED: 20 image changes a minute; `retryAt` and Retry-After say when to try again",
};

const doneErrors = {
  400: "TYPE_MISMATCH: only link cards can be marked done",
  404: "Card not found",
  409: "The card is in Trash",
  429: "RATE_LIMITED",
};

export const cardOperations = {
  listCards: {
    summary: "List cards",
    query: Schema.Struct({
      q: Schema.optionalKey(
        Schema.String.annotate({
          description: `${SEARCH_QUERY_HELP} A \`-\` binds tightest, then a space, then \`OR\`; lowercase \`or\` and a \`-\` inside a word (\`to-do\`) are plain text. Several \`price:\` bounds make a range. Cards tagged \`secret\` or \`hidden\` (\`isHidden\`) are left out of every list unless the search names one of those tags: \`q=#secret\`, \`q=tag:hidden\` or \`tag=secret\` (\`-tag:hidden\` never shows them, and \`tag:hidden OR tag:x\` shows them only through the \`tag:hidden\` side). The plain word \`secret\` does not show them.`,
        })
      ),
      similarTo: Schema.optionalKey(
        Schema.String.annotate({
          description:
            'A card id: only the cards closest to it in meaning, of any type, never the card itself (the same as `like:<id>` in `q`). Other parameters narrow them and `sort` orders them. A malformed id returns `400 INVALID_INPUT`; a card in Trash or not found returns no items with `similarity: "unavailable"`.',
        })
      ),
      mode: Schema.optionalKey(
        Schema.Literals(SEARCH_MODES)
          .check(documented({ default: "hybrid" }))
          .annotate({
            message: refused(
              "mode",
              "must be `hybrid`, `keyword` or `semantic`"
            ),
            queryReading: TEXT,
            description:
              "How `q` finds cards: `hybrid` (default) matches words and meaning, so `cozy reading nook` also finds a photo of an armchair by a window; `keyword` matches words only; `semantic` matches meaning only. Filters, qualifiers and `sort` apply in every mode. The response's `searchMode` says which ran.",
          })
      ),
      id: Schema.optionalKey(
        Schema.Array(Schema.String).annotate({
          description: `A card id; repeat for up to ${PUBLIC_API_MAX_LIMIT}. Returns exactly those cards outside Trash, archived and hidden ones included, in the order asked, as one page; ids not found are left out. Combine only with \`include\`: any other parameter returns \`400 INVALID_INPUT\`.`,
        })
      ),
      limit: limit(),
      cursor: Schema.optionalKey(Schema.String),
      sort: Schema.optionalKey(
        Schema.Literals(PUBLIC_API_CARD_SORTS).annotate({
          message: refused(
            "sort",
            `must be one of: ${PUBLIC_API_CARD_SORTS.join(", ")}`
          ),
          queryReading: TEXT,
          description:
            "Order by the date each card was last saved (`savedAt`): `newest` (default) or `oldest`. Saving a link that's already in Teak moves its card to the top of `newest`; an imported card keeps its original date. Or `shuffle`: a stable random order picked by `shuffleSeed`. A search, tag or folder shuffles its matches (a search its best 400, a tag or folder its newest 2,000). Or `relevance` (Best match), with `q`: the search's top 64 results by how well they match its words, then the rest in search order. Without `q` it is `newest`. The response's `relevanceRanked` says whether the top results were scored; the first page decides, and every later page keeps its order. Or `title` (A–Z by the title Teak shows the card under, ignoring case and accents), `site` (websites A–Z, cards without a site last), `updated` (last edited first) or `opened` (last opened in a Teak app first, never-opened cards last); ties go newest first. These four order a listing's or search's first 5,000 matches.",
        })
      ),
      shuffleSeed: Schema.optionalKey(
        Schema.Finite.check(Schema.isInt())
          .check(Schema.isGreaterThanOrEqualTo(0))
          .check(Schema.isLessThanOrEqualTo(2_147_483_647))
          .annotate({
            queryReading: { invalid: "absent" },
            description:
              "Required with `sort=shuffle`: a whole number from 0 to 2147483647. The same seed gives the same order on every page and device; pick a new one to reshuffle. A `cursor` only works with the seed that issued it.",
          })
      ),
      type: Schema.optionalKey(
        Schema.Array(Schema.Literals(PUBLIC_API_CARD_TYPES)).annotate({
          message: refused(
            "type",
            `must be one of: ${PUBLIC_API_CARD_TYPES.join(", ")}`
          ),
          queryReading: TEXT,
          description:
            "Repeat to match any selected card type, for example type=image&type=link.",
        })
      ),
      tag: Schema.optionalKey(Schema.String),
      favorited: flag("favorited"),
      pinned: flag(
        "pinned",
        "Only cards pinned to the top of the library, like `q=is:pinned`. Without a search, the pinned cards come back in their pinned order as one page."
      ),
      trashed: flag("trashed", "List only cards in Trash when true."),
      folder: Schema.optionalKey(
        Schema.String.annotate({
          description:
            "Only cards in this folder; for a smart folder, the cards its search matches (combined with `q`). An unknown folder returns 404.",
        })
      ),
      archived: Schema.optionalKey(
        Schema.Literals(ARCHIVED_FILTERS).annotate({
          message: refused(
            "archived",
            "must be `exclude`, `only` or `include`"
          ),
          queryReading: { trim: true },
          description:
            "Archived cards to list: `exclude` (the default) leaves them out, `only` lists just them, `include` lists them with the rest. Trash lists every trashed card whatever this says.",
        })
      ),
      style: repeatable(ANY_VALUE),
      hue: repeatable(ANY_VALUE),
      hex: repeatable(ANY_VALUE),
      createdAfter: Schema.optionalKey(
        Schema.Finite.annotate({
          message: refused("createdAfter", UNIX_MS),
          queryReading: { blank: "absent" },
          description:
            "Only cards saved at or after this time (Unix ms): the card's `savedAt`, which is when it was created unless the same link was saved again since.",
        })
      ),
      createdBefore: Schema.optionalKey(
        Schema.Finite.annotate({
          message: refused("createdBefore", UNIX_MS),
          queryReading: { blank: "absent" },
          description:
            "Only cards saved at or before this time (Unix ms), by `savedAt`.",
        })
      ),
      date: Schema.optionalKey(
        Schema.String.annotate({
          queryReading: TEXT,
          description:
            "When cards were saved, in English words: `today`, `yesterday`, `last week`, `monday`, `this month`, `june 2024`, `2024`, `2024-06-05`, or two of them with `to` between. Read by the calendar of `timeZone`; weeks start on Sunday. `createdAfter` or `createdBefore` sent too replaces its start or end. Words Teak can't read return `400 INVALID_INPUT`.",
        })
      ),
      timeZone: Schema.optionalKey(
        Schema.String.annotate({
          queryReading: TEXT,
          description:
            "The caller's IANA time zone, such as `Europe/Paris`, for the words in `date`; UTC without it. Sent without a date, it also lets `q` hold one at its start or end: `figma last week` finds `figma` among cards saved last week. The answer's `understood` says what was read as a date.",
        })
      ),
      include: Schema.optionalKey(
        Schema.String.annotate({
          description: "Comma-separated values: content, metadata, processing",
        })
      ),
    }),
    response: CardsPageResponse,
    responseDescription: "Paginated card list",
    errors: { 400: "Invalid request" },
  },
  createCard: {
    summary: "Create a card",
    description:
      "Saves a card. Saving a link that's already in Teak makes no second card: when the save is just the link (`url`, or `content` that is only the link) and a card outside Trash has the same link, ignoring `http`/`https`, `www.`, a trailing slash, a `#fragment` and `utm_*`/`fbclid`/`gclid` parameters, that card moves to the top of `sort=newest` and comes back from Archive. The response is still `status: \"created\"` with code 200, plus `resaved: true` (and `wasArchived: true` when it was archived). Tags and notes sent with a re-save are ignored; PATCH the card to add them. A re-save counts toward the rate limit but not the free plan's card limit. A link with other text in `content` always makes a new card. Replaying an `Idempotency-Key` returns the first response.",
    body: CreateCardRequest,
    response: CreateCardResponse,
    responseDescription: "Created card",
  },
  createUpload: {
    summary: "Create a presigned upload",
    description:
      "Answers a signed URL to PUT the file to. Send `card` with what the card should hold and Teak makes it as soon as the file is in: the PUT's answer then carries `data.cardId` and `data.appUrl`. When it carries neither, or you sent no `card`, make the card with POST /v1/cards and the `fileKey`; it never makes a second one. With a `card.saveId` whose card is already made, this answers with that `cardId` and there is nothing to upload.",
    response: CreateUploadResponse,
    responseDescription: "Prepared direct file upload",
  },
  createPageSnapshotUpload: {
    summary: "Upload the page a link was saved from",
    description:
      "For a browser extension saving the page someone is looking at: the rendered HTML, gzipped, becomes the link's saved copy, so pages behind a sign-in or built by scripts are kept as they were seen. Teak keeps a private copy of each link's page either way; without a snapshot it fetches the page itself.",
    response: CreateUploadResponse,
    responseDescription:
      "A signed URL. PUT the gzipped page to uploadUrl with Content-Type: application/gzip and exactly `bytes` bytes, then pass fileKey as pageSnapshotKey to POST /v1/cards",
    errors: {
      400: "INVALID_INPUT: `bytes` is missing or not a whole number",
      413: "PAGE_SNAPSHOT_TOO_LARGE: over 20 MiB gzipped",
      429: "RATE_LIMITED: 60 snapshots a minute; `retryAt` and Retry-After say when to try again",
    },
  },
  bulkCards: {
    summary: "Execute bulk card operations",
    body: BulkCardsRequest,
    response: BulkCardsResponse,
    responseDescription: "Bulk operation result",
  },
  listCardChanges: {
    summary: "List card changes since a timestamp",
    query: Schema.Struct({
      since: Schema.Finite.annotate({
        message: refused("since", UNIX_MS),
        missing: refused("since", "is required"),
      }),
      cursor: Schema.optionalKey(Schema.String),
      limit: limit(),
    }),
    response: CardChangesResponse,
    responseDescription: "Incremental card changes",
    errors: {
      400: "INVALID_INPUT: `since` is missing or isn't a Unix time in milliseconds, or `limit` isn't a whole number from 1 up",
    },
  },
  reorderPinnedCards: {
    summary: "Reorder pinned cards",
    description:
      "Sets the order of the cards pinned to the top of the library. List every pinned card's id once, first to last; get them with `GET /v1/cards?pinned=true`.",
    response: PinnedCardsResponse,
    responseDescription: "The pinned cards in their new order",
    errors: {
      400: "INVALID_INPUT: `cardIds` doesn't list every pinned card exactly once",
    },
  },
  findDuplicateCard: {
    summary: "Find a non-deleted card saved from the same link",
    description:
      "Matches a card outside Trash saved from the same link, ignoring `http`/`https`, a leading `www.`, a trailing slash, a `#fragment` (except `#/` and `#!` routes) and `utm_*`, `fbclid` and `gclid` parameters. Other parameters, their order and the path's case count. Archived cards match; when several do, the newest is returned. Percent-encode `#` in the `url` parameter, or the client drops the fragment before sending.",
    query: Schema.Struct({
      url: Url.check(Schema.isMaxLength(8192))
        .check(
          Schema.makeFilter((url: string) => isSafeExternalUrl(url.trim()))
        )
        .annotate({ message: "Provide an HTTP or HTTPS URL" }),
    }),
    response: DuplicateCard,
    responseDescription: "Matching card ID, or null",
    errors: {
      400: "Invalid URL",
      401: "Invalid or revoked credentials",
      429: "Rate limit exceeded",
    },
  },
  getCard: {
    summary: "Get a card",
    query: Schema.Struct({
      includeTrashed: flag(
        "includeTrashed",
        "Return the card even when it is in Trash (with `isDeleted: true`) when true; otherwise a card in Trash is 404."
      ),
    }),
    response: Card,
    responseDescription: "Card details",
  },
  updateCard: {
    summary: "Update a card",
    body: UpdateCardRequest,
    response: Card,
    responseDescription: "Updated card",
    errors: {
      409: "CONFLICT: the link has highlights, so its `url` can't change until they are removed",
    },
  },
  deleteCard: {
    summary: "Delete a card",
    query: Schema.Struct({
      permanent: flag(
        "permanent",
        "Permanently remove a card that is already in Trash, and its files, when true; otherwise move the card to Trash."
      ),
    }),
    responseDescription: "Card deleted",
    errors: {
      404: "Card not found",
      409: "NOT_IN_TRASH: permanent deletes need the card in Trash first",
    },
  },
  restoreCard: {
    summary: "Restore a card from Trash",
    responseDescription: "Card restored",
  },
  getCardContent: {
    summary: "Get a card's text",
    query: Schema.Struct({
      kind: Schema.optionalKey(
        Schema.Literals(CARD_CONTENT_KINDS).annotate({
          message: refused(
            "kind",
            `must be one of: ${CARD_CONTENT_KINDS.join(", ")}`
          ),
          description:
            "Which text to return when a card has more than one. Without it the response is a link's article, then a document's text, then a transcript, then a note's content.",
        })
      ),
    }),
    response: CardText,
    responseDescription: "The card's full stored text",
    errors: {
      400: "INVALID_INPUT: `kind` isn't one of the listed kinds",
      404: "Card not found, or NO_CONTENT: the card has no stored text (of that `kind`, when given)",
    },
  },
  refreshCard: {
    summary: "Refresh a card's details",
    description:
      "Clears the card's AI summary, tags and transcript, then runs the whole processing pipeline again: link metadata, previews, summary, tags and transcript.",
    status: 202,
    response: RefreshQueued,
    responseDescription:
      "Processing queued. Poll GET /v1/cards/{cardId} until processingStatus settles",
    errors: {
      404: "Card not found",
      409: "The card is in Trash",
      429: "Re-run too soon: once per card per minute and six cards per minute; `retryAt` and Retry-After say when to try again",
    },
  },
  createThumbnailUpload: {
    summary: "Upload a link's image",
    description:
      "Starts replacing a link card's image. Works at the free plan's card limit: no card is created.",
    response: CreateUploadResponse,
    responseDescription:
      "A signed URL. PUT the bytes to uploadUrl with the same Content-Type, then pass fileKey to PUT /v1/cards/{cardId}/thumbnail",
    errors: thumbnailErrors,
  },
  setCardThumbnail: {
    summary: "Replace a link's image",
    description:
      "Uses an uploaded image as the link card's image. It stays through Refresh details and new link previews until it is reset.",
    response: ThumbnailChanged,
    responseDescription:
      "The card, showing the new image as linkPreviewImageUrl with thumbnailOverridden true",
    errors: thumbnailErrors,
  },
  resetCardThumbnail: {
    summary: "Reset a link's image",
    description:
      "Goes back to the image Teak found for the link and deletes the uploaded one.",
    response: ThumbnailChanged,
    responseDescription:
      "The card, back on the image Teak found (or its screenshot). Resetting a card without a chosen image changes nothing",
    errors: thumbnailErrors,
  },
  markCardDone: {
    summary: "Mark a link done",
    description:
      "Marks a link card read, watched, listened, bought, cooked, played or done, depending on its category. Only link cards can be marked done.",
    response: Card,
    responseDescription:
      "The card with `completedAt` set. Marking a card that is already done keeps its first `completedAt`",
    errors: doneErrors,
  },
  unmarkCardDone: {
    summary: "Unmark a link done",
    description: "Clears a link card's done state.",
    response: Card,
    responseDescription:
      "The card with `completedAt` null. Unmarking a card that isn't done changes nothing",
    errors: doneErrors,
  },
  saveCardPdf: {
    summary: "Save a paper's PDF",
    description:
      "Saves an arXiv link's paper as its own document card. Saving the same link again returns that card; a save still running answers 409 IN_PROGRESS. Counts as a new card toward the plan's limit.",
    status: 201,
    response: SavedPdf,
    responseDescription: "A new document card holding the paper's PDF",
    orStatus: {
      200: "The document an earlier save made from this link, with `created: false`",
    },
    errors: {
      400: "INVALID_INPUT: the card is not an arXiv link with a PDF (a withdrawn paper has none). CARD_LIMIT_REACHED: the free plan's card limit",
      404: "Card not found",
      409: "CONFLICT: the card is in Trash. IN_PROGRESS: a save of this PDF is still running; try again in a moment",
      413: "FILE_TOO_LARGE: the PDF is over 100 MB",
      415: "UNSUPPORTED_TYPE: arXiv didn't answer with a PDF",
      429: "RATE_LIMITED: 30 new cards a minute, as for creating cards",
      503: "SERVICE_UNAVAILABLE: arXiv couldn't be reached",
    },
  },
  setCardFavorite: {
    summary: "Set favorite state",
    response: Card,
    responseDescription: "Updated favorite state",
  },
  setCardPinned: {
    summary: "Pin or unpin a card",
    description: `Pins a card to the top of the library, or unpins it. A new pin goes first. Up to ${MAX_PINNED_CARDS} cards can be pinned, and archiving or trashing a card unpins it.`,
    response: Card,
    responseDescription:
      "The card with its new `isPinned`. Pinning a pinned card, or unpinning one that isn't, changes nothing",
    errors: {
      400: `PIN_LIMIT_REACHED: ${MAX_PINNED_CARDS} cards are already pinned; unpin one first`,
      404: "Card not found",
      409: "CONFLICT: the card is archived; archived cards can't be pinned",
    },
  },
} satisfies ApiOperations;
