import { PUBLIC_API_MAX_LIMIT } from "@teak/shared/service/publicApiLimits";
import { REVISIT_DECK_SIZE } from "@teak/shared/cards/revisit";
import { CARD_LIST_SORTS } from "@teak/shared/search/sort";
import { Schema } from "effect";
import { PUBLIC_API_CARD_TYPES, SEARCH_MODES } from "../contract";
import type { QueryReading } from "../requestCheck";
import {
  CardBacklinks,
  CardLinkSuggestions,
  CardLinkTargets,
  HiddenCards,
  LibraryMeaningRequest,
  LibrarySearch,
  LibrarySearchOutcome,
  LinkCheck,
  LinkOpenTarget,
  LinkPaste,
  LinkPasteStarted,
  MediaUrl,
  RecordRevisitedRequest,
  RefreshMediaUrlRequest,
  RevisitDeckRequest,
  SimilarSummary,
  StartLinkPasteRequest,
  TopSites,
  TrashCount,
  UndoThumbnail,
  UndoThumbnailRequest,
  VaultSetup,
} from "../schemas/cardHelpers";
import { CardsPageResponse, RevisitDeck } from "../schemas/cards";
import type { ApiOperations } from "./build";
import { pageCursor, pageLimit, refused } from "./query";

const HIDDEN_CARD_VIEWS = ["all", "favorites", "archive", "trash"] as const;
const TOP_SITES_DEFAULT_LIMIT = 8;
const TOP_SITES_MAX_LIMIT = 20;

/** A `LibrarySearch` field as a query parameter, with its one refusal. */
const libraryParam = <S extends Schema.Top>(
  field: Schema.optionalKey<S>,
  name: string,
  problem: string,
  reading?: QueryReading
) =>
  Schema.optionalKey(
    field.schema.annotate({
      message: refused(name, problem),
      ...(reading ? { queryReading: reading } : {}),
    })
  );

const MUST_BE_FLAG = "must be `true` or `false`";
const MUST_BE_NUMBER = "must be a number";
const BLANK_IS_ABSENT: QueryReading = { blank: "absent" };

/**
 * The library grid's query: its search, as the vault reads the query
 * string (a blank number is no number), plus the page.
 */
const LIBRARY_QUERY = Schema.Struct({
  ...LibrarySearch.fields,
  type: libraryParam(
    LibrarySearch.fields.type,
    "type",
    `must be one of: ${PUBLIC_API_CARD_TYPES.join(", ")}`
  ),
  favorited: libraryParam(
    LibrarySearch.fields.favorited,
    "favorited",
    MUST_BE_FLAG
  ),
  trashed: libraryParam(LibrarySearch.fields.trashed, "trashed", MUST_BE_FLAG),
  archived: libraryParam(
    LibrarySearch.fields.archived,
    "archived",
    "must be `exclude` or `only`"
  ),
  savedFrom: libraryParam(
    LibrarySearch.fields.savedFrom,
    "savedFrom",
    MUST_BE_NUMBER,
    BLANK_IS_ABSENT
  ),
  savedTo: libraryParam(
    LibrarySearch.fields.savedTo,
    "savedTo",
    MUST_BE_NUMBER,
    BLANK_IS_ABSENT
  ),
  sort: libraryParam(
    LibrarySearch.fields.sort,
    "sort",
    `must be one of: ${CARD_LIST_SORTS.join(", ")}`
  ),
  shuffleSeed: libraryParam(
    LibrarySearch.fields.shuffleSeed,
    "shuffleSeed",
    "must be a whole number",
    BLANK_IS_ABSENT
  ),
  mode: libraryParam(
    LibrarySearch.fields.mode,
    "mode",
    `must be one of: ${SEARCH_MODES.join(", ")}`
  ),
  excludePinned: libraryParam(
    LibrarySearch.fields.excludePinned,
    "excludePinned",
    MUST_BE_FLAG
  ),
  cachedRelevance: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "With `sort=relevance`: order the best matches by the scores `requestLibraryRelevance` saved",
      message: refused("cachedRelevance", MUST_BE_FLAG),
    })
  ),
  gridPreview: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Send each page in the grid's smaller shape: the start of long content, without notes, transcripts, article details, link facts or file previews. Searches ignore it. Read a card individually for its complete text and details.",
      message: refused("gridPreview", MUST_BE_FLAG),
    })
  ),
  cursor: pageCursor,
  limit: pageLimit(
    `Cards per page. A whole number above ${PUBLIC_API_MAX_LIMIT} returns ${PUBLIC_API_MAX_LIMIT}.`
  ),
});

const notFound = { 404: "NOT_FOUND: no such card" };

/** The card helpers behind Teak's app screens. */
export const cardHelperOperations = {
  getVaultSetup: {
    summary: "Whether a new vault is still being set up",
    description:
      "A new account gets sample cards; poll while `status` is `running`.",
    security: "session",
    response: VaultSetup,
  },
  recordCardOpened: {
    summary: "Record that a Teak app opened a card",
    description:
      "No request body. Sets when the card was last opened, for `sort=opened`; it doesn't move `updatedAt`. Cards in Trash return 404.",
    security: "session",
    responseDescription: "Recorded",
    errors: notFound,
  },
  getTrashCount: {
    summary: "Count the cards in Trash",
    security: "session",
    response: TrashCount,
  },
  emptyTrash: {
    summary: "Delete the cards in Trash for good",
    description:
      "Deletes up to one batch of trashed cards; `more` says whether to call again.",
    security: "session",
    response: TrashCount,
    errors: { 429: "RATE_LIMITED: Trash was emptied too often" },
  },
  listTopSites: {
    summary: "The sites the newest links come from most",
    security: "session",
    query: Schema.Struct({
      limit: Schema.optionalKey(
        Schema.Finite.annotate({
          description: `How many sites, default ${TOP_SITES_DEFAULT_LIMIT}; rounded down and kept from 1 to ${TOP_SITES_MAX_LIMIT}`,
          message: refused("limit", "must be a number"),
        })
      ),
    }),
    response: TopSites,
  },
  getHiddenCards: {
    summary: "Whether an empty view hides cards",
    security: "session",
    query: Schema.Struct({
      view: Schema.optionalKey(
        Schema.Literals(HIDDEN_CARD_VIEWS).annotate({
          description: "all, favorites, archive or trash",
          message: refused(
            "view",
            `must be one of: ${HIDDEN_CARD_VIEWS.join(", ")}`
          ),
        })
      ),
      folder: Schema.optionalKey(
        Schema.String.annotate({ description: "A folder ID" })
      ),
    }),
    response: HiddenCards,
  },
  listLibraryCards: {
    summary: "A page of the library grid",
    description:
      "The search Teak's apps run for the library grid, with each card as `listCards` lists it with every `include`, and images sized for the grid. Words match at once; matches by meaning and Best match order join once `requestLibraryMeaning` or `requestLibraryRelevance` answer `ok`. `cursor` only works with the search that issued it.",
    security: "session",
    query: LIBRARY_QUERY,
    response: CardsPageResponse,
    errors: { 400: "INVALID_INPUT: a parameter or cursor is not valid" },
  },
  recordCardRevisited: {
    summary: "Record that a card was kept in Revisit",
    description:
      "Takes the card off today's Revisit deck on every device and ranks it behind cards nobody has looked at lately. It moves neither `updatedAt` nor `sort=opened`. Cards in Trash return 404.",
    security: "session",
    body: RecordRevisitedRequest,
    responseDescription: "Recorded",
    errors: notFound,
  },
  dealRevisitDeck: {
    summary: "Today's Revisit deck",
    description: `Up to ${REVISIT_DECK_SIZE} cards from the view to keep or archive, the same on every device until midnight. Teak picks at random among cards not saved, opened or kept in the last 30 days, then the ones seen longest ago. Asking again answers what is left of the deck; once nothing is left, the next ${REVISIT_DECK_SIZE} are dealt.`,
    security: "session",
    body: RevisitDeckRequest,
    response: RevisitDeck,
    errors: { 400: "INVALID_INPUT: a field is not valid" },
  },
  requestLibraryMeaning: {
    summary: "Look up the library grid's search by meaning",
    description:
      "Waits up to about 5 seconds for Teak to find the cards that match the search box by meaning, so the next `listLibraryCards` read includes them.",
    security: "session",
    body: LibraryMeaningRequest,
    response: LibrarySearchOutcome,
  },
  requestLibraryRelevance: {
    summary: "Score the library grid's best matches",
    description:
      "For `sort=relevance`: scores the search's top matches by how well they match its words, so `listLibraryCards` with `cachedRelevance=true` orders them.",
    security: "session",
    body: LibrarySearch,
    response: LibrarySearchOutcome,
  },
  listCardLinkSuggestions: {
    summary: "Cards to link to as someone types",
    security: "session",
    query: Schema.Struct({
      q: Schema.optionalKey(
        Schema.String.annotate({ description: "What they typed" })
      ),
      exclude: Schema.optionalKey(
        Schema.String.annotate({
          description: "A card ID to leave out, such as the one being edited",
        })
      ),
    }),
    response: CardLinkSuggestions,
  },
  listCardLinkTargets: {
    summary: "The titles of linked cards",
    security: "session",
    query: Schema.Struct({
      id: Schema.optionalKey(
        Schema.Array(Schema.String).annotate({
          description: "A card ID; repeat for several",
        })
      ),
    }),
    response: CardLinkTargets,
  },
  getCardFileUrl: {
    summary: "A download link for a card's file",
    security: "session",
    response: MediaUrl,
  },
  refreshCardMediaUrl: {
    summary: "A fresh link to one of a card's files or images",
    security: "session",
    body: RefreshMediaUrlRequest,
    response: MediaUrl,
  },
  getCardSimilarSummary: {
    summary: "Whether Teak can find cards like this one yet",
    security: "session",
    response: SimilarSummary,
  },
  listCardBacklinks: {
    summary: "The cards that link to this one",
    security: "session",
    response: CardBacklinks,
  },
  undoCardThumbnail: {
    summary: "Undo a link's image change",
    security: "session",
    body: UndoThumbnailRequest,
    response: UndoThumbnail,
    errors: notFound,
  },
  getCardLinkCheck: {
    summary: "Whether a link was found dead",
    security: "session",
    response: LinkCheck,
  },
  checkCardLink: {
    summary: "Check a link before opening it",
    description:
      "Says whether to open the original page or the saved copy, checking the page when it's due.",
    security: "session",
    response: LinkOpenTarget,
  },
  startLinkPaste: {
    summary: "Save many pasted links",
    security: "session",
    body: StartLinkPasteRequest,
    response: LinkPasteStarted,
    status: 202,
  },
  getLinkPaste: {
    summary: "How a link paste is going",
    security: "session",
    response: LinkPaste,
    errors: { 404: "NOT_FOUND: no such paste" },
  },
} satisfies ApiOperations;
