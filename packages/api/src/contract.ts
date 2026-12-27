/**
 * The public API's operations (method and path) and the values its inputs
 * take, in one place. The backend, the OpenAPI document, the MCP server, the
 * SDK, the CLI and the Core Worker read them from here. Who may call an
 * operation, its JSON body and its answer are declared beside it in Effect
 * Schema (`./openapi/<area>.ts`, `./bodies.ts`); `v1Security` and
 * `v1ReadsBody` in `./httpApi.ts` read them.
 */

import {
  COLOR_HUE_BUCKETS,
  cardTypes,
  VISUAL_STYLE_TAXONOMY,
} from "@teak/shared/constants";
import {
  PUBLIC_API_DEFAULT_LIMIT,
  PUBLIC_API_MAX_LIMIT,
} from "@teak/shared/publicApiLimits";
import { SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION } from "@teak/shared/search/constants";
import { SEARCH_MODES } from "@teak/shared/search/semantic";
import { MAX_SHUFFLE_SEED } from "@teak/shared/search/shuffle";
import { CARD_LIST_SORTS } from "@teak/shared/search/sort";
import { Data, Result } from "effect";

export {
  BULK_CARD_OPERATIONS,
  type BulkCardOperation,
} from "@teak/shared/bulkItems";
export {
  PUBLIC_API_DEFAULT_LIMIT,
  PUBLIC_API_MAX_BULK_ITEMS,
  PUBLIC_API_MAX_LIMIT,
} from "@teak/shared/publicApiLimits";
export { SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION as MAX_VISUAL_FILTERS } from "@teak/shared/search/constants";
export { SEARCH_MODES, type SearchMode } from "@teak/shared/search/semantic";
export { MAX_SHUFFLE_SEED } from "@teak/shared/search/shuffle";

export type PublicApiMethod = "DELETE" | "GET" | "PATCH" | "POST" | "PUT";

export interface PublicApiOperationSpec {
  readonly method: PublicApiMethod;
  /** OpenAPI path template: `{name}` marks a path parameter. */
  readonly path: string;
}

/** Every public operation, by its OpenAPI `operationId`, in document order. */
export const PUBLIC_API_OPERATIONS = {
  disconnectOAuthConsent: { method: "POST", path: "/v1/oauth/disconnect" },
  getMe: { method: "GET", path: "/v1/me" },
  getHealth: { method: "GET", path: "/healthz" },
  getApiDiscovery: { method: "GET", path: "/v1" },
  listCards: { method: "GET", path: "/v1/cards" },
  createCard: { method: "POST", path: "/v1/cards" },
  createUpload: { method: "POST", path: "/v1/uploads" },
  createPageSnapshotUpload: {
    method: "POST",
    path: "/v1/page-snapshots/upload",
  },
  bulkCards: { method: "POST", path: "/v1/cards/bulk" },
  listCardChanges: { method: "GET", path: "/v1/cards/changes" },
  reorderPinnedCards: {
    method: "PUT",
    path: "/v1/cards/pinned/order",
  },
  findDuplicateCard: { method: "GET", path: "/v1/cards/duplicate" },
  getCard: { method: "GET", path: "/v1/cards/{cardId}" },
  updateCard: { method: "PATCH", path: "/v1/cards/{cardId}" },
  deleteCard: { method: "DELETE", path: "/v1/cards/{cardId}" },
  restoreCard: { method: "POST", path: "/v1/cards/{cardId}/restore" },
  getCardContent: { method: "GET", path: "/v1/cards/{cardId}/content" },
  refreshCard: { method: "POST", path: "/v1/cards/{cardId}/refresh" },
  createThumbnailUpload: {
    method: "POST",
    path: "/v1/cards/{cardId}/thumbnail/upload",
  },
  setCardThumbnail: {
    method: "PUT",
    path: "/v1/cards/{cardId}/thumbnail",
  },
  resetCardThumbnail: {
    method: "DELETE",
    path: "/v1/cards/{cardId}/thumbnail",
  },
  markCardDone: { method: "POST", path: "/v1/cards/{cardId}/done" },
  unmarkCardDone: { method: "DELETE", path: "/v1/cards/{cardId}/done" },
  saveCardPdf: { method: "POST", path: "/v1/cards/{cardId}/save-pdf" },
  setCardFavorite: {
    method: "PATCH",
    path: "/v1/cards/{cardId}/favorite",
  },
  setCardPinned: {
    method: "PATCH",
    path: "/v1/cards/{cardId}/pin",
  },
  listTags: { method: "GET", path: "/v1/tags" },
  renameTag: { method: "POST", path: "/v1/tags/rename" },
  mergeTags: { method: "POST", path: "/v1/tags/merge" },
  deleteTag: { method: "POST", path: "/v1/tags/delete" },
  getTagOperation: {
    method: "GET",
    path: "/v1/tags/operations/{operationId}",
  },
  listFolders: { method: "GET", path: "/v1/folders" },
  createFolder: { method: "POST", path: "/v1/folders" },
  getFolder: { method: "GET", path: "/v1/folders/{folderId}" },
  updateFolder: {
    method: "PATCH",
    path: "/v1/folders/{folderId}",
  },
  deleteFolder: { method: "DELETE", path: "/v1/folders/{folderId}" },
  addCardsToFolder: {
    method: "POST",
    path: "/v1/folders/{folderId}/cards",
  },
  removeCardsFromFolder: {
    method: "DELETE",
    path: "/v1/folders/{folderId}/cards",
  },
  getFolderRuleRun: {
    method: "GET",
    path: "/v1/folders/{folderId}/rule-runs/{runId}",
  },
  undoFolderRuleRun: {
    method: "POST",
    path: "/v1/folders/{folderId}/rule-runs/{runId}/undo",
  },
  listHighlights: { method: "GET", path: "/v1/cards/{cardId}/highlights" },
  createHighlight: {
    method: "POST",
    path: "/v1/cards/{cardId}/highlights",
  },
  updateHighlight: {
    method: "PATCH",
    path: "/v1/highlights/{highlightId}",
  },
  deleteHighlight: { method: "DELETE", path: "/v1/highlights/{highlightId}" },
  startExport: { method: "POST", path: "/v1/exports" },
  getLatestExport: { method: "GET", path: "/v1/exports/latest" },
  getAuthConfig: {
    method: "GET",
    path: "/v1/auth/config",
  },
  bootstrapAccount: {
    method: "POST",
    path: "/v1/me/bootstrap",
  },
  updateMe: { method: "PATCH", path: "/v1/me" },
  deleteMe: { method: "DELETE", path: "/v1/me" },
  listApiKeys: { method: "GET", path: "/v1/api-keys" },
  createApiKey: {
    method: "POST",
    path: "/v1/api-keys",
  },
  revokeAllApiKeys: {
    method: "DELETE",
    path: "/v1/api-keys",
  },
  rotateApiKey: {
    method: "POST",
    path: "/v1/api-keys/{keyId}/rotate",
  },
  revokeApiKey: {
    method: "DELETE",
    path: "/v1/api-keys/{keyId}",
  },
  listSessions: { method: "GET", path: "/v1/sessions" },
  revokeOtherSessions: {
    method: "DELETE",
    path: "/v1/sessions",
  },
  revokeSession: {
    method: "DELETE",
    path: "/v1/sessions/{sessionId}",
  },
  listConnections: {
    method: "GET",
    path: "/v1/connections",
  },
  disconnectConnection: {
    method: "DELETE",
    path: "/v1/connections/{consentId}",
  },
  getBilling: { method: "GET", path: "/v1/billing" },
  createCheckout: {
    method: "POST",
    path: "/v1/billing/checkout",
  },
  createBillingPortal: {
    method: "POST",
    path: "/v1/billing/portal",
  },
  getEmailSaving: {
    method: "GET",
    path: "/v1/email-saving",
  },
  setEmailSaving: {
    method: "PUT",
    path: "/v1/email-saving",
  },
  getVaultSetup: {
    method: "GET",
    path: "/v1/vault-setup",
  },
  getTrashCount: { method: "GET", path: "/v1/trash/count" },
  emptyTrash: { method: "DELETE", path: "/v1/trash" },
  listTopSites: {
    method: "GET",
    path: "/v1/cards/top-sites",
  },
  getHiddenCards: {
    method: "GET",
    path: "/v1/cards/hidden",
  },
  listLibraryCards: {
    method: "GET",
    path: "/v1/cards/library",
  },
  recordCardOpened: {
    method: "POST",
    path: "/v1/cards/{cardId}/opened",
  },
  recordCardRevisited: {
    method: "POST",
    path: "/v1/cards/{cardId}/revisited",
  },
  dealRevisitDeck: {
    method: "POST",
    path: "/v1/cards/revisit",
  },
  requestLibraryMeaning: {
    method: "POST",
    path: "/v1/cards/library/meaning",
  },
  requestLibraryRelevance: {
    method: "POST",
    path: "/v1/cards/library/relevance",
  },
  listCardLinkSuggestions: {
    method: "GET",
    path: "/v1/cards/link-suggestions",
  },
  listCardLinkTargets: {
    method: "GET",
    path: "/v1/cards/link-targets",
  },
  getCardFileUrl: {
    method: "GET",
    path: "/v1/cards/{cardId}/file-url",
  },
  refreshCardMediaUrl: {
    method: "POST",
    path: "/v1/cards/{cardId}/media-url",
  },
  getCardSimilarSummary: {
    method: "GET",
    path: "/v1/cards/{cardId}/similar-summary",
  },
  listCardBacklinks: {
    method: "GET",
    path: "/v1/cards/{cardId}/backlinks",
  },
  undoCardThumbnail: {
    method: "POST",
    path: "/v1/cards/{cardId}/thumbnail/undo",
  },
  getCardLinkCheck: {
    method: "GET",
    path: "/v1/cards/{cardId}/link-check",
  },
  checkCardLink: {
    method: "POST",
    path: "/v1/cards/{cardId}/link-check",
  },
  startLinkPaste: {
    method: "POST",
    path: "/v1/link-pastes",
  },
  getLinkPaste: {
    method: "GET",
    path: "/v1/link-pastes/{pasteId}",
  },
  prepareMultipartUpload: {
    method: "POST",
    path: "/v1/uploads/multipart",
  },
  recordMultipartPart: {
    method: "POST",
    path: "/v1/uploads/multipart/{sessionId}/parts",
  },
  completeMultipartUpload: {
    method: "POST",
    path: "/v1/uploads/multipart/{sessionId}/complete",
  },
  getLatestImport: {
    method: "GET",
    path: "/v1/imports/latest",
  },
  createImport: {
    method: "POST",
    path: "/v1/imports",
  },
  resumeImport: {
    method: "POST",
    path: "/v1/imports/resume",
  },
  recordImportPart: {
    method: "POST",
    path: "/v1/imports/{importId}/parts",
  },
  completeImport: {
    method: "POST",
    path: "/v1/imports/{importId}/complete",
  },
  cancelImport: {
    method: "POST",
    path: "/v1/imports/{importId}/cancel",
  },
  getImportReportUrl: {
    method: "GET",
    path: "/v1/imports/{importId}/report",
  },
  listImportFailures: {
    method: "GET",
    path: "/v1/imports/{importId}/failures",
  },
  cancelExport: {
    method: "POST",
    path: "/v1/exports/{exportId}/cancel",
  },
  getExportDownloadUrl: {
    method: "GET",
    path: "/v1/exports/{exportId}/download",
  },
  previewFolderRule: {
    method: "GET",
    path: "/v1/folders/rule-preview",
  },
  restoreFolder: {
    method: "POST",
    path: "/v1/folders/{folderId}/restore",
  },
  setCardFolders: {
    method: "PUT",
    path: "/v1/cards/{cardId}/folders",
  },
  getTagSummary: {
    method: "GET",
    path: "/v1/tags/summary",
  },
  requestTagSummary: {
    method: "POST",
    path: "/v1/tags/summary",
  },
  getLatestTagOperation: {
    method: "GET",
    path: "/v1/tags/operations/latest",
  },
} as const satisfies Record<string, PublicApiOperationSpec>;

export type PublicApiOperationId = keyof typeof PUBLIC_API_OPERATIONS;

export const PUBLIC_API_OPERATION_IDS = Object.keys(
  PUBLIC_API_OPERATIONS
) as PublicApiOperationId[];

export type PublicApiQueryValue =
  | boolean
  | number
  | string
  | readonly string[]
  | undefined;

/** One call to an operation by id, with its inputs as values. */
export interface PublicApiOperationCall {
  body?: unknown;
  headers?: HeadersInit;
  operationId: PublicApiOperationId;
  params?: Readonly<Record<string, string>>;
  query?: Readonly<Record<string, PublicApiQueryValue>>;
}

/** An operation's method and path. */
export const publicApiOperationSpec = (
  id: PublicApiOperationId
): PublicApiOperationSpec => PUBLIC_API_OPERATIONS[id];

const operationSpec = publicApiOperationSpec;

export const publicApiPathParams = (id: PublicApiOperationId): string[] =>
  operationSpec(id)
    .path.split("/")
    .filter((segment) => segment.startsWith("{"))
    .map((segment) => segment.slice(1, -1));

class PathParameterMissing extends Data.TaggedError("PathParameterMissing")<{
  readonly message: string;
}> {}

// Not exported: the SDK's Promise entry ships this file's declarations, which
// must read without `effect` installed.
const checkPublicApiPath = (
  id: PublicApiOperationId,
  params: Readonly<Record<string, string>> = {}
): Result.Result<string, PathParameterMissing> =>
  Result.all(
    operationSpec(id)
      .path.split("/")
      .map((segment) => {
        if (!segment.startsWith("{")) {
          return Result.succeed(segment);
        }
        const name = segment.slice(1, -1);
        const value = params[name];
        return value
          ? Result.succeed(encodeURIComponent(value))
          : Result.fail(
              new PathParameterMissing({
                message: `${id} needs the path parameter ${name}`,
              })
            );
      })
  ).pipe(Result.map((segments) => segments.join("/")));

/** An operation's path with its parameters filled in; throws if one is missing. */
export const publicApiPath = (
  id: PublicApiOperationId,
  params: Readonly<Record<string, string>> = {}
): string => Result.getOrThrow(checkPublicApiPath(id, params));

/** `GET /v1/cards/:cardId`: how `GET /v1` lists an operation. */
export const publicApiEndpointLabel = (id: PublicApiOperationId): string => {
  const { method, path } = operationSpec(id);
  return `${method} ${path.replace(/\{(\w+)\}/g, ":$1")}`;
};

interface CompiledPath {
  operations: Map<PublicApiMethod, PublicApiOperationId>;
  segments: string[];
  staticSegments: number;
}

const compilePaths = (): CompiledPath[] => {
  const byPath = new Map<string, CompiledPath>();
  for (const id of PUBLIC_API_OPERATION_IDS) {
    const { method, path } = operationSpec(id);
    let compiled = byPath.get(path);
    if (!compiled) {
      const segments = path.split("/");
      compiled = {
        operations: new Map(),
        segments,
        staticSegments: segments.filter((segment) => !segment.startsWith("{"))
          .length,
      };
      byPath.set(path, compiled);
    }
    compiled.operations.set(method, id);
  }
  // A path written out wins over a template it also fits, so
  // `/v1/cards/changes` is never read as the card `changes`, whatever the
  // method.
  return [...byPath.values()].sort(
    (left, right) => right.staticSegments - left.staticSegments
  );
};

const COMPILED_PATHS = compilePaths();

const matchSegments = (
  path: CompiledPath,
  parts: readonly string[]
): Record<string, string> | null => {
  if (path.segments.length !== parts.length) {
    return null;
  }
  const params: Record<string, string> = {};
  for (const [index, segment] of path.segments.entries()) {
    const part = parts[index] ?? "";
    if (!segment.startsWith("{")) {
      if (segment !== part) {
        return null;
      }
      continue;
    }
    if (!part) {
      return null;
    }
    const decoded = Result.try(() => decodeURIComponent(part));
    if (Result.isFailure(decoded)) {
      return null;
    }
    params[segment.slice(1, -1)] = decoded.success;
  }
  return params;
};

/** The most specific API path a request path is, with its parameters. */
const resolvePath = (
  pathname: string
): { params: Record<string, string>; path: CompiledPath } | null => {
  const parts = pathname.split("/");
  for (const path of COMPILED_PATHS) {
    const params = matchSegments(path, parts);
    if (params) {
      return { params, path };
    }
  }
  return null;
};

export interface PublicApiMatch {
  operationId: PublicApiOperationId;
  params: Record<string, string>;
}

export const matchPublicApiOperation = (
  method: string,
  pathname: string
): PublicApiMatch | null => {
  const resolved = resolvePath(pathname);
  const operationId = resolved?.path.operations.get(method as PublicApiMethod);
  return resolved && operationId
    ? { operationId, params: resolved.params }
    : null;
};

const METHOD_ORDER: readonly PublicApiMethod[] = [
  "GET",
  "POST",
  "PATCH",
  "PUT",
  "DELETE",
];

/**
 * The methods the API serves on the path a request names, or none when it
 * isn't one of its endpoints: 405 against 404 for a request no operation
 * takes.
 */
export const publicApiMethodsFor = (pathname: string): PublicApiMethod[] => {
  const operations = resolvePath(pathname)?.path.operations;
  return operations
    ? METHOD_ORDER.filter((method) => operations.has(method))
    : [];
};

export const PUBLIC_API_CARD_TYPES = cardTypes;
export const PUBLIC_API_CARD_SORTS = CARD_LIST_SORTS;
export const ARCHIVED_FILTERS = ["exclude", "only", "include"] as const;
export type ArchivedFilter = (typeof ARCHIVED_FILTERS)[number];
export const CARD_LIST_INCLUDES = [
  "content",
  "metadata",
  "processing",
] as const;
export type CardListInclude = (typeof CARD_LIST_INCLUDES)[number];
export const CARD_CONTENT_KINDS = [
  "article",
  "document",
  "transcript",
  "content",
] as const;

/**
 * What `q` accepts, written once for every surface that describes it. A
 * test checks it names every qualifier and `is:` value the parser reads.
 */
export const SEARCH_QUERY_HELP =
  'Search text with optional qualifiers: tag:name or #name, type:link, is:fav, is:pinned (cards pinned to the top), is:archived, is:done (links marked done), is:todo (links to read, watch or buy that are not done yet), is:gone (links whose page is gone from the web), site:github.com, folder:"Reading list", like:<cardId> (the cards closest in meaning to that card), mood:"moody brutalist" (images by mood), price:<100 (also >, <=, >= and =; only links with a price match), text:"total due" (only the words Teak read in images, video thumbnails, link previews and scanned PDFs) and "quoted phrases". A - before a word, phrase or qualifier leaves those cards out (design -figma, -tag:old; not like: or mood:), uppercase OR matches either side (tag:fonts OR tag:type), and parentheses group: (site:github.com OR site:gitlab.com) -is:archived. Qualifiers combine with the other filters.';

/** How a card list parameter's value is written. */
export type CardListParamKind =
  | "boolean"
  | "enum"
  | "integer"
  | "text"
  | "timestamp";

export interface CardListParamSpec {
  /**
   * The value the API uses when the parameter is left out: sending it is
   * the same as leaving it out.
   */
  readonly default?: number | string;
  /** What the parameter does, in words any surface can show. */
  readonly doc: string;
  readonly kind: CardListParamKind;
  /** Several values, comma-separated, in one parameter. */
  readonly list?: true;
  /** The largest value, or for a repeatable one the most values. */
  readonly max?: number;
  readonly min?: number;
  /** Repeat the parameter to match any of several values. */
  readonly repeatable?: true;
  /** The values an `enum` takes. */
  readonly values?: readonly string[];
}

/**
 * The query parameters `listCards` takes, which every surface offers, and
 * what each one takes. Each surface names its own inputs (the SDK calls `q`
 * `query`, the CLI has its own flags); a test checks every one offers each
 * parameter. The order is the order the SDK writes them.
 */
export const CARD_LIST_PARAMS = {
  q: { kind: "text", doc: SEARCH_QUERY_HELP },
  type: {
    kind: "enum",
    values: cardTypes,
    repeatable: true,
    doc: "One card type, or several to match any of them",
  },
  style: {
    kind: "enum",
    values: VISUAL_STYLE_TAXONOMY,
    repeatable: true,
    max: SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION,
    doc: "Visual styles: cards matching any of them",
  },
  hue: {
    kind: "enum",
    values: COLOR_HUE_BUCKETS,
    repeatable: true,
    max: SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION,
    doc: "Color families: cards with any of them",
  },
  hex: {
    kind: "text",
    repeatable: true,
    max: SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION,
    doc: "Exact colors such as #112233",
  },
  tag: { kind: "text", doc: "Exact tag" },
  folder: { kind: "text", doc: "Only cards in this folder id" },
  cursor: { kind: "text", doc: "pageInfo.nextCursor from the previous page" },
  include: {
    kind: "enum",
    values: CARD_LIST_INCLUDES,
    list: true,
    doc: "Extra field sets; content is always included",
  },
  favorited: { kind: "boolean", doc: "true lists favorites only" },
  pinned: {
    kind: "boolean",
    doc: "true lists only cards pinned to the top of the library; without q they come back in their pinned order",
  },
  trashed: { kind: "boolean", doc: "true lists cards in Trash only" },
  archived: {
    kind: "enum",
    values: ARCHIVED_FILTERS,
    default: "exclude",
    doc: "Archived cards: exclude (default) leaves them out, only lists just them, include lists them too",
  },
  similarTo: {
    kind: "text",
    doc: "A card id: only the cards closest to it in meaning (the same as like:<cardId> in q)",
  },
  mode: {
    kind: "enum",
    values: SEARCH_MODES,
    default: "hybrid",
    doc: "How q finds cards: hybrid (default) matches words and meaning, keyword matches words only, semantic matches meaning only",
  },
  sort: {
    kind: "enum",
    values: CARD_LIST_SORTS,
    default: "newest",
    doc: "newest (default) or oldest by saved date, shuffle (a stable random order that needs shuffleSeed), relevance (best match, with q), title (A–Z by the title Teak shows), site (websites A–Z, cards without one last), updated (last edited first) or opened (last opened in a Teak app first)",
  },
  shuffleSeed: {
    kind: "integer",
    min: 0,
    max: MAX_SHUFFLE_SEED,
    doc: "Required with sort shuffle: the same seed gives the same order, a new one reshuffles",
  },
  createdAfter: {
    kind: "timestamp",
    doc: "Saved at or after this time (Unix ms): the card's savedAt, its creation time unless saved again",
  },
  createdBefore: {
    kind: "timestamp",
    doc: "Saved at or before this time (Unix ms), by savedAt",
  },
  date: {
    kind: "text",
    doc: "When cards were saved, in words: today, last week, june 2024, 2024-06-05, or two with to between; read in timeZone",
  },
  timeZone: {
    kind: "text",
    doc: "The caller's IANA time zone, such as Europe/Paris (UTC without it). Without a date it also reads one at the start or end of q, such as figma last week",
  },
  limit: {
    kind: "integer",
    min: 1,
    max: PUBLIC_API_MAX_LIMIT,
    default: PUBLIC_API_DEFAULT_LIMIT,
    doc: "How many cards one page holds",
  },
} as const satisfies Record<string, CardListParamSpec>;
/**
 * `GET /v1/cards?id=`: not a filter but a lookup of exactly those cards,
 * which takes no other parameter but `include`. Apps that keep a copy of the
 * library use it to fetch fresh signed file links, so it isn't one of the
 * card list parameters every surface offers.
 */
export const CARD_ID_LOOKUP_PARAM = "id";

export type CardListParam = keyof typeof CARD_LIST_PARAMS;
export const CARD_LIST_PARAM_NAMES = Object.keys(
  CARD_LIST_PARAMS
) as CardListParam[];

/** Every `code` an API error body can carry. */
export const PUBLIC_API_ERROR_CODES = [
  "ACCOUNT_UNAVAILABLE",
  "BAD_REQUEST",
  "CARD_LIMIT_REACHED",
  "CONFLICT",
  "CONTENT_TOO_LARGE",
  "FILE_TOO_LARGE",
  "FOLDER_LIMIT",
  "FORBIDDEN",
  "HIGHLIGHT_LIMIT",
  "IN_PROGRESS",
  "INTERNAL_ERROR",
  "INVALID_API_KEY",
  "INVALID_INPUT",
  "INVALID_STORAGE_KEY",
  "INVALID_UTF8",
  "LIMIT_REACHED",
  "METHOD_NOT_ALLOWED",
  "NOT_FOUND",
  "NO_ARTICLE",
  "NO_CONTENT",
  "NOT_IN_TRASH",
  "PAGE_SNAPSHOT_TOO_LARGE",
  "PIN_LIMIT_REACHED",
  "QUOTE_NOT_FOUND",
  "TAG_EXISTS",
  "TAG_OPERATION_RUNNING",
  "RATE_LIMITED",
  "RULE_LIMIT",
  "SERVICE_UNAVAILABLE",
  "SESSION_REQUIRED",
  "SMART_FOLDER",
  "TYPE_MISMATCH",
  "UNAUTHORIZED",
  "UNSUPPORTED_TYPE",
] as const;
export type PublicApiErrorCode = (typeof PUBLIC_API_ERROR_CODES)[number];

/**
 * Card error codes the API never returns: the web app's limit on files in
 * one drop. The API saves one file per card.
 */
export const APP_ONLY_CARD_ERROR_CODES = ["TOO_MANY_FILES"] as const;

/** OAuth discovery documents, served beside the API and the MCP server. */
export const TEAK_OAUTH_CLIENTS_PATH = "/.well-known/teak-oauth-clients.json";
export const OAUTH_PROTECTED_RESOURCE_PATH =
  "/.well-known/oauth-protected-resource";
export const OAUTH_PROTECTED_RESOURCE_PATHS = [
  OAUTH_PROTECTED_RESOURCE_PATH,
  `${OAUTH_PROTECTED_RESOURCE_PATH}/mcp`,
] as const;
export const WELL_KNOWN_PATHS = [
  ...OAUTH_PROTECTED_RESOURCE_PATHS,
  TEAK_OAUTH_CLIENTS_PATH,
] as const;
