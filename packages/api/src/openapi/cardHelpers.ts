import { Schema } from "effect";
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
  RefreshMediaUrlRequest,
  SimilarSummary,
  StartLinkPasteRequest,
  TopSites,
  TrashCount,
  UndoThumbnail,
  UndoThumbnailRequest,
  VaultSetup,
} from "../schemas/cardHelpers";
import { CardsPageResponse } from "../schemas/cards";
import type { ApiOperations } from "./build";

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
        Schema.Finite.check(Schema.isInt())
          .check(Schema.isGreaterThanOrEqualTo(1))
          .annotate({ description: "How many sites" })
      ),
    }),
    response: TopSites,
  },
  getHiddenCards: {
    summary: "Whether an empty view hides cards",
    security: "session",
    query: Schema.Struct({
      view: Schema.optionalKey(
        Schema.Literals(["all", "favorites", "archive", "trash"]).annotate({
          description: "all, favorites, archive or trash",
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
    query: Schema.Struct({
      ...LibrarySearch.fields,
      ...{
        cachedRelevance: Schema.optionalKey(
          Schema.Boolean.annotate({
            description:
              "With `sort=relevance`: order the best matches by the scores `requestLibraryRelevance` saved",
          })
        ),
        cursor: Schema.optionalKey(
          Schema.String.annotate({
            description: "The `nextCursor` of the page before",
          })
        ),
        limit: Schema.optionalKey(
          Schema.Finite.check(Schema.isInt())
            .check(Schema.isGreaterThanOrEqualTo(1))
            .annotate({ description: "Cards per page" })
        ),
      },
    }),
    response: CardsPageResponse,
    errors: { 400: "INVALID_INPUT: a parameter or cursor is not valid" },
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
