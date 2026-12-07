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
} from "../publicApiSchemas/cardHelpers";
import {
  jsonSchema,
  pathParameter,
  queryParameter,
  zodOperation,
} from "./fromZod";
import type { OpenApiOperations } from "./operations";

const cardId = [pathParameter("cardId")];

/** `LibrarySearch` as query parameters: repeat an array's name per value. */
const libraryParameters = Object.entries(
  jsonSchema(LibrarySearch).properties as Record<
    string,
    Record<string, unknown>
  >
).map(([name, { description, ...schema }]) => ({
  ...queryParameter(name, String(description ?? ""), schema),
  ...(schema.type === "array" ? { explode: true, style: "form" } : {}),
}));
const notFound = { 404: "NOT_FOUND: no such card" };

/** The card helpers behind Teak's app screens. */
export const cardHelperOperations = {
  getVaultSetup: zodOperation({
    summary: "Whether a new vault is still being set up",
    description:
      "A new account gets sample cards; poll while `status` is `running`.",
    security: "session",
    response: VaultSetup,
  }),
  getTrashCount: zodOperation({
    summary: "Count the cards in Trash",
    security: "session",
    response: TrashCount,
  }),
  emptyTrash: zodOperation({
    summary: "Delete the cards in Trash for good",
    description:
      "Deletes up to one batch of trashed cards; `more` says whether to call again.",
    security: "session",
    response: TrashCount,
    errors: { 429: "RATE_LIMITED: Trash was emptied too often" },
  }),
  listTopSites: zodOperation({
    summary: "The sites the newest links come from most",
    security: "session",
    parameters: [
      queryParameter("limit", "How many sites", {
        type: "integer",
        minimum: 1,
      }),
    ],
    response: TopSites,
  }),
  getHiddenCards: zodOperation({
    summary: "Whether an empty view hides cards",
    security: "session",
    parameters: [
      queryParameter("view", "all, favorites, archive or trash", {
        type: "string",
        enum: ["all", "favorites", "archive", "trash"],
      }),
      queryParameter("folder", "A folder ID"),
    ],
    response: HiddenCards,
  }),
  listLibraryCards: zodOperation({
    summary: "A page of the library grid",
    description:
      "The search Teak's apps run for the library grid, with each card as `listCards` lists it with every `include`, and images sized for the grid. Words match at once; matches by meaning and Best match order join once `requestLibraryMeaning` or `requestLibraryRelevance` answer `ok`. `cursor` only works with the search that issued it.",
    security: "session",
    parameters: [
      ...libraryParameters,
      queryParameter(
        "cachedRelevance",
        "With `sort=relevance`: order the best matches by the scores `requestLibraryRelevance` saved",
        { type: "boolean" }
      ),
      queryParameter("cursor", "The `nextCursor` of the page before"),
      queryParameter("limit", "Cards per page", {
        type: "integer",
        minimum: 1,
      }),
    ],
    response: { $ref: "#/components/schemas/CardsPageResponse" },
    errors: { 400: "INVALID_INPUT: a parameter or cursor is not valid" },
  }),
  requestLibraryMeaning: zodOperation({
    summary: "Look up the library grid's search by meaning",
    description:
      "Waits up to about 5 seconds for Teak to find the cards that match the search box by meaning, so the next `listLibraryCards` read includes them.",
    security: "session",
    body: LibraryMeaningRequest,
    response: LibrarySearchOutcome,
  }),
  requestLibraryRelevance: zodOperation({
    summary: "Score the library grid's best matches",
    description:
      "For `sort=relevance`: scores the search's top matches by how well they match its words, so `listLibraryCards` with `cachedRelevance=true` orders them.",
    security: "session",
    body: LibrarySearch,
    response: LibrarySearchOutcome,
  }),
  listCardLinkSuggestions: zodOperation({
    summary: "Cards to link to as someone types",
    security: "session",
    parameters: [
      queryParameter("q", "What they typed"),
      queryParameter(
        "exclude",
        "A card ID to leave out, such as the one being edited"
      ),
    ],
    response: CardLinkSuggestions,
  }),
  listCardLinkTargets: zodOperation({
    summary: "The titles of linked cards",
    security: "session",
    parameters: [
      {
        ...queryParameter("id", "A card ID; repeat for several", {
          type: "array",
          items: { type: "string" },
        }),
        explode: true,
        style: "form",
      },
    ],
    response: CardLinkTargets,
  }),
  getCardFileUrl: zodOperation({
    summary: "A download link for a card's file",
    security: "session",
    parameters: cardId,
    response: MediaUrl,
  }),
  refreshCardMediaUrl: zodOperation({
    summary: "A fresh link to one of a card's files or images",
    security: "session",
    parameters: cardId,
    body: RefreshMediaUrlRequest,
    response: MediaUrl,
  }),
  getCardSimilarSummary: zodOperation({
    summary: "Whether Teak can find cards like this one yet",
    security: "session",
    parameters: cardId,
    response: SimilarSummary,
  }),
  listCardBacklinks: zodOperation({
    summary: "The cards that link to this one",
    security: "session",
    parameters: cardId,
    response: CardBacklinks,
  }),
  undoCardThumbnail: zodOperation({
    summary: "Undo a link's image change",
    security: "session",
    parameters: cardId,
    body: UndoThumbnailRequest,
    response: UndoThumbnail,
    errors: notFound,
  }),
  getCardLinkCheck: zodOperation({
    summary: "Whether a link was found dead",
    security: "session",
    parameters: cardId,
    response: LinkCheck,
  }),
  checkCardLink: zodOperation({
    summary: "Check a link before opening it",
    description:
      "Says whether to open the original page or the saved copy, checking the page when it's due.",
    security: "session",
    parameters: cardId,
    response: LinkOpenTarget,
  }),
  startLinkPaste: zodOperation({
    summary: "Save many pasted links",
    security: "session",
    body: StartLinkPasteRequest,
    response: LinkPasteStarted,
    status: 202,
  }),
  getLinkPaste: zodOperation({
    summary: "How a link paste is going",
    security: "session",
    parameters: [pathParameter("pasteId")],
    response: LinkPaste,
    errors: { 404: "NOT_FOUND: no such paste" },
  }),
} satisfies OpenApiOperations;
