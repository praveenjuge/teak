/**
 * The public API's operations and the values its inputs take, in one place.
 * The backend, the OpenAPI document, the MCP server, the SDK, the CLI
 * and the Core Worker read them from here, so an operation is declared once.
 * The JSON bodies operations read are declared beside them, as Zod schemas,
 * in `publicApiBodies.ts` (kept apart so the SDK doesn't bundle Zod).
 */
import {
  COLOR_HUE_BUCKETS,
  cardTypes,
  VISUAL_STYLE_TAXONOMY,
} from "./constants";
import {
  PUBLIC_API_DEFAULT_LIMIT,
  PUBLIC_API_MAX_LIMIT,
} from "./publicApiLimits";
import { SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION } from "./search/constants";
import { MAX_SHUFFLE_SEED } from "./search/shuffle";
import { CARD_LIST_SORTS } from "./search/sort";

export {
  PUBLIC_API_DEFAULT_LIMIT,
  PUBLIC_API_MAX_BULK_ITEMS,
  PUBLIC_API_MAX_LIMIT,
} from "./publicApiLimits";
export { SEARCH_MAX_VISUAL_FILTERS_PER_DIMENSION as MAX_VISUAL_FILTERS } from "./search/constants";
export { MAX_SHUFFLE_SEED } from "./search/shuffle";

export type PublicApiMethod = "DELETE" | "GET" | "PATCH" | "POST" | "PUT";

export interface PublicApiOperationSpec {
  /**
   * `session`: only a person signed in to a Teak app (an AuthKit session
   * token) may call it, never an API key or Connect token. Account changes
   * such as API keys, sessions, billing and deletion are this kind.
   * `public`: answered with no credential at all.
   */
  readonly access?: "public" | "session";
  /** Whether the operation reads a JSON request body. */
  readonly body?: true;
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
  createCard: { method: "POST", path: "/v1/cards", body: true },
  createUpload: { method: "POST", path: "/v1/uploads", body: true },
  createPageSnapshotUpload: {
    method: "POST",
    path: "/v1/page-snapshots/upload",
    body: true,
  },
  bulkCards: { method: "POST", path: "/v1/cards/bulk", body: true },
  listCardChanges: { method: "GET", path: "/v1/cards/changes" },
  reorderPinnedCards: {
    method: "PUT",
    path: "/v1/cards/pinned/order",
    body: true,
  },
  findDuplicateCard: { method: "GET", path: "/v1/cards/duplicate" },
  getCard: { method: "GET", path: "/v1/cards/{cardId}" },
  updateCard: { method: "PATCH", path: "/v1/cards/{cardId}", body: true },
  deleteCard: { method: "DELETE", path: "/v1/cards/{cardId}" },
  restoreCard: { method: "POST", path: "/v1/cards/{cardId}/restore" },
  getCardContent: { method: "GET", path: "/v1/cards/{cardId}/content" },
  refreshCard: { method: "POST", path: "/v1/cards/{cardId}/refresh" },
  createThumbnailUpload: {
    method: "POST",
    path: "/v1/cards/{cardId}/thumbnail/upload",
    body: true,
  },
  setCardThumbnail: {
    method: "PUT",
    path: "/v1/cards/{cardId}/thumbnail",
    body: true,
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
    body: true,
  },
  setCardPinned: {
    method: "PATCH",
    path: "/v1/cards/{cardId}/pin",
    body: true,
  },
  listTags: { method: "GET", path: "/v1/tags" },
  renameTag: { method: "POST", path: "/v1/tags/rename", body: true },
  mergeTags: { method: "POST", path: "/v1/tags/merge", body: true },
  deleteTag: { method: "POST", path: "/v1/tags/delete", body: true },
  getTagOperation: {
    method: "GET",
    path: "/v1/tags/operations/{operationId}",
  },
  listFolders: { method: "GET", path: "/v1/folders" },
  createFolder: { method: "POST", path: "/v1/folders", body: true },
  getFolder: { method: "GET", path: "/v1/folders/{folderId}" },
  updateFolder: {
    method: "PATCH",
    path: "/v1/folders/{folderId}",
    body: true,
  },
  deleteFolder: { method: "DELETE", path: "/v1/folders/{folderId}" },
  addCardsToFolder: {
    method: "POST",
    path: "/v1/folders/{folderId}/cards",
    body: true,
  },
  removeCardsFromFolder: {
    method: "DELETE",
    path: "/v1/folders/{folderId}/cards",
    body: true,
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
    body: true,
  },
  updateHighlight: {
    method: "PATCH",
    path: "/v1/highlights/{highlightId}",
    body: true,
  },
  deleteHighlight: { method: "DELETE", path: "/v1/highlights/{highlightId}" },
  startExport: { method: "POST", path: "/v1/exports" },
  getLatestExport: { method: "GET", path: "/v1/exports/latest" },
  getAuthConfig: {
    method: "GET",
    path: "/v1/auth/config",
    access: "public",
  },
  bootstrapAccount: {
    method: "POST",
    path: "/v1/me/bootstrap",
    body: true,
    access: "session",
  },
  updateMe: { method: "PATCH", path: "/v1/me", body: true, access: "session" },
  deleteMe: { method: "DELETE", path: "/v1/me", access: "session" },
  listApiKeys: { method: "GET", path: "/v1/api-keys", access: "session" },
  createApiKey: {
    method: "POST",
    path: "/v1/api-keys",
    body: true,
    access: "session",
  },
  revokeAllApiKeys: {
    method: "DELETE",
    path: "/v1/api-keys",
    access: "session",
  },
  rotateApiKey: {
    method: "POST",
    path: "/v1/api-keys/{keyId}/rotate",
    access: "session",
  },
  revokeApiKey: {
    method: "DELETE",
    path: "/v1/api-keys/{keyId}",
    access: "session",
  },
  listSessions: { method: "GET", path: "/v1/sessions", access: "session" },
  revokeOtherSessions: {
    method: "DELETE",
    path: "/v1/sessions",
    access: "session",
  },
  revokeSession: {
    method: "DELETE",
    path: "/v1/sessions/{sessionId}",
    access: "session",
  },
  listConnections: {
    method: "GET",
    path: "/v1/connections",
    access: "session",
  },
  disconnectConnection: {
    method: "DELETE",
    path: "/v1/connections/{consentId}",
    access: "session",
  },
  getBilling: { method: "GET", path: "/v1/billing", access: "session" },
  createCheckout: {
    method: "POST",
    path: "/v1/billing/checkout",
    body: true,
    access: "session",
  },
  createBillingPortal: {
    method: "POST",
    path: "/v1/billing/portal",
    access: "session",
  },
  getEmailSaving: {
    method: "GET",
    path: "/v1/email-saving",
    access: "session",
  },
  setEmailSaving: {
    method: "PUT",
    path: "/v1/email-saving",
    body: true,
    access: "session",
  },
  getVaultSetup: {
    method: "GET",
    path: "/v1/vault-setup",
    access: "session",
  },
  getTrashCount: { method: "GET", path: "/v1/trash/count", access: "session" },
  emptyTrash: { method: "DELETE", path: "/v1/trash", access: "session" },
  listTopSites: {
    method: "GET",
    path: "/v1/cards/top-sites",
    access: "session",
  },
  getHiddenCards: {
    method: "GET",
    path: "/v1/cards/hidden",
    access: "session",
  },
  listLibraryCards: {
    method: "GET",
    path: "/v1/cards/library",
    access: "session",
  },
  recordCardOpened: {
    method: "POST",
    path: "/v1/cards/{cardId}/opened",
    access: "session",
  },
  requestLibraryMeaning: {
    method: "POST",
    path: "/v1/cards/library/meaning",
    body: true,
    access: "session",
  },
  requestLibraryRelevance: {
    method: "POST",
    path: "/v1/cards/library/relevance",
    body: true,
    access: "session",
  },
  listCardLinkSuggestions: {
    method: "GET",
    path: "/v1/cards/link-suggestions",
    access: "session",
  },
  listCardLinkTargets: {
    method: "GET",
    path: "/v1/cards/link-targets",
    access: "session",
  },
  getCardFileUrl: {
    method: "GET",
    path: "/v1/cards/{cardId}/file-url",
    access: "session",
  },
  refreshCardMediaUrl: {
    method: "POST",
    path: "/v1/cards/{cardId}/media-url",
    body: true,
    access: "session",
  },
  getCardSimilarSummary: {
    method: "GET",
    path: "/v1/cards/{cardId}/similar-summary",
    access: "session",
  },
  listCardBacklinks: {
    method: "GET",
    path: "/v1/cards/{cardId}/backlinks",
    access: "session",
  },
  undoCardThumbnail: {
    method: "POST",
    path: "/v1/cards/{cardId}/thumbnail/undo",
    body: true,
    access: "session",
  },
  getCardLinkCheck: {
    method: "GET",
    path: "/v1/cards/{cardId}/link-check",
    access: "session",
  },
  checkCardLink: {
    method: "POST",
    path: "/v1/cards/{cardId}/link-check",
    access: "session",
  },
  startLinkPaste: {
    method: "POST",
    path: "/v1/link-pastes",
    body: true,
    access: "session",
  },
  getLinkPaste: {
    method: "GET",
    path: "/v1/link-pastes/{pasteId}",
    access: "session",
  },
  prepareMultipartUpload: {
    method: "POST",
    path: "/v1/uploads/multipart",
    body: true,
    access: "session",
  },
  recordMultipartPart: {
    method: "POST",
    path: "/v1/uploads/multipart/{sessionId}/parts",
    body: true,
    access: "session",
  },
  completeMultipartUpload: {
    method: "POST",
    path: "/v1/uploads/multipart/{sessionId}/complete",
    access: "session",
  },
  getLatestImport: {
    method: "GET",
    path: "/v1/imports/latest",
    access: "session",
  },
  createImport: {
    method: "POST",
    path: "/v1/imports",
    body: true,
    access: "session",
  },
  resumeImport: {
    method: "POST",
    path: "/v1/imports/resume",
    body: true,
    access: "session",
  },
  recordImportPart: {
    method: "POST",
    path: "/v1/imports/{importId}/parts",
    body: true,
    access: "session",
  },
  completeImport: {
    method: "POST",
    path: "/v1/imports/{importId}/complete",
    access: "session",
  },
  cancelImport: {
    method: "POST",
    path: "/v1/imports/{importId}/cancel",
    access: "session",
  },
  getImportReportUrl: {
    method: "GET",
    path: "/v1/imports/{importId}/report",
    access: "session",
  },
  listImportFailures: {
    method: "GET",
    path: "/v1/imports/{importId}/failures",
    access: "session",
  },
  cancelExport: {
    method: "POST",
    path: "/v1/exports/{exportId}/cancel",
    access: "session",
  },
  getExportDownloadUrl: {
    method: "GET",
    path: "/v1/exports/{exportId}/download",
    access: "session",
  },
  previewFolderRule: {
    method: "GET",
    path: "/v1/folders/rule-preview",
    access: "session",
  },
  restoreFolder: {
    method: "POST",
    path: "/v1/folders/{folderId}/restore",
    access: "session",
  },
  setCardFolders: {
    method: "PUT",
    path: "/v1/cards/{cardId}/folders",
    body: true,
    access: "session",
  },
  getTagSummary: {
    method: "GET",
    path: "/v1/tags/summary",
    access: "session",
  },
  requestTagSummary: {
    method: "POST",
    path: "/v1/tags/summary",
    access: "session",
  },
  getLatestTagOperation: {
    method: "GET",
    path: "/v1/tags/operations/latest",
    access: "session",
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

const OPERATION_SPECS = new Map<PublicApiOperationId, PublicApiOperationSpec>(
  Object.entries(PUBLIC_API_OPERATIONS) as [
    PublicApiOperationId,
    PublicApiOperationSpec,
  ][]
);

/** An operation's method, path and body rule. */
export const publicApiOperationSpec = (
  id: PublicApiOperationId
): PublicApiOperationSpec => {
  const spec = OPERATION_SPECS.get(id);
  if (!spec) {
    throw new Error(`Unknown public API operation: ${id}`);
  }
  return spec;
};

const operationSpec = publicApiOperationSpec;

export const publicApiPathParams = (id: PublicApiOperationId): string[] =>
  operationSpec(id)
    .path.split("/")
    .filter((segment) => segment.startsWith("{"))
    .map((segment) => segment.slice(1, -1));

export const publicApiPath = (
  id: PublicApiOperationId,
  params: Readonly<Record<string, string>> = {}
): string =>
  operationSpec(id)
    .path.split("/")
    .map((segment) => {
      if (!segment.startsWith("{")) {
        return segment;
      }
      const name = segment.slice(1, -1);
      const value = params[name];
      if (!value) {
        throw new Error(`${id} needs the path parameter ${name}`);
      }
      return encodeURIComponent(value);
    })
    .join("/");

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
    try {
      params[segment.slice(1, -1)] = decodeURIComponent(part);
    } catch {
      return null;
    }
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
export const BULK_CARD_OPERATIONS = [
  "create",
  "update",
  "favorite",
  "delete",
  "archive",
  "unarchive",
  "addTags",
  "removeTags",
  "restore",
  "addToFolder",
  "removeFromFolder",
  "moveToFolder",
] as const;
export type BulkCardOperation = (typeof BULK_CARD_OPERATIONS)[number];
/** How a search finds cards: words and meaning, words only, meaning only. */
export const SEARCH_MODES = ["hybrid", "keyword", "semantic"] as const;
export type SearchMode = (typeof SEARCH_MODES)[number];

/**
 * What `q` accepts, written once for every surface that describes it. A
 * test checks it names every qualifier and `is:` value the parser reads.
 */
export const SEARCH_QUERY_HELP =
  'Search text with optional qualifiers: tag:name or #name, type:link, is:fav, is:pinned (cards pinned to the top), is:archived, is:done (links marked done), is:todo (links to read, watch or buy that are not done yet), site:github.com, folder:"Reading list", like:<cardId> (the cards closest in meaning to that card), mood:"moody brutalist" (images by mood), price:<100 (also >, <=, >= and =; only links with a price match), text:"total due" (only the words Teak read in images, video thumbnails, link previews and scanned PDFs) and "quoted phrases". A - before a word, phrase or qualifier leaves those cards out (design -figma, -tag:old; not like: or mood:), uppercase OR matches either side (tag:fonts OR tag:type), and parentheses group: (site:github.com OR site:gitlab.com) -is:archived. Qualifiers combine with the other filters.';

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
  limit: {
    kind: "integer",
    min: 1,
    max: PUBLIC_API_MAX_LIMIT,
    default: PUBLIC_API_DEFAULT_LIMIT,
    doc: "How many cards one page holds",
  },
} as const satisfies Record<string, CardListParamSpec>;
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
