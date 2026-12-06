// References to the app API's functions, by name.
//
// A reference is the function's name (`"cards:getCards"`): the route the
// app API serves it on (`POST /app/cards/getCards`). Its type carries the
// function's kind, arguments and result.

import type { AppFunctions } from "./appFunctions";

type Functions = AppFunctions;

export type FunctionName = keyof Functions;

export type FunctionKind = "action" | "mutation" | "query";

/** A reference to a function of one kind (any kind by default). */
export type FunctionRef<K extends FunctionKind = FunctionKind> = {
  [N in FunctionName]: Functions[N]["kind"] extends K ? N : never;
}[FunctionName];

export type FunctionArgs<F extends FunctionName> = Functions[F]["args"];

export type FunctionResult<F extends FunctionName> = Functions[F]["returns"];

/** A function's arguments as a rest parameter: optional when it takes none. */
export type OptionalRestArgs<F extends FunctionName> =
  keyof FunctionArgs<F> extends never
    ? [args?: Record<string, never>]
    : [args: FunctionArgs<F>];

/** What a paginated read takes to read one page. */
export interface PaginationOptions {
  cursor: string | null;
  endCursor?: string | null;
  id?: number;
  maximumBytesRead?: number;
  maximumRowsRead?: number;
  numItems: number;
}

export type { PaginationResult } from "./appTypes";

/** `Omit` that keeps a union's members apart. */
export type BetterOmit<T, K extends keyof T> = {
  [P in keyof T as P extends K ? never : P]: T[P];
};

const ref = <N extends FunctionName>(name: N): N => name;

/** The app API's functions, which the web, Apple and Android apps call. */
export const api = {
  accountDeletion: {
    deleteMyAccount: ref("accountDeletion:deleteMyAccount"),
  },
  apiKeys: {
    createUserApiKey: ref("apiKeys:createUserApiKey"),
    listUserApiKeys: ref("apiKeys:listUserApiKeys"),
    revokeAllUserApiKeys: ref("apiKeys:revokeAllUserApiKeys"),
    revokeUserApiKey: ref("apiKeys:revokeUserApiKey"),
    rotateUserApiKey: ref("apiKeys:rotateUserApiKey"),
  },
  auth: {
    getAuthMode: ref("auth:getAuthMode"),
    getAuthUser: ref("auth:getAuthUser"),
    getCardCreationStatus: ref("auth:getCardCreationStatus"),
    getCurrentUser: ref("auth:getCurrentUser"),
  },
  billing: {
    createCheckoutLink: ref("billing:createCheckoutLink"),
    createCustomerPortal: ref("billing:createCustomerPortal"),
    getBillingStatus: ref("billing:getBillingStatus"),
    getSubscriptionStatus: ref("billing:getSubscriptionStatus"),
  },
  card: {
    linkCheck: {
      checkCardLinkForOpen: ref("card/linkCheck:checkCardLinkForOpen"),
      getLinkCheck: ref("card/linkCheck:getLinkCheck"),
    },
    pasteLinks: {
      getLinkPaste: ref("card/pasteLinks:getLinkPaste"),
      startLinkPaste: ref("card/pasteLinks:startLinkPaste"),
    },
    saveLinkedPdf: {
      saveLinkedPdf: ref("card/saveLinkedPdf:saveLinkedPdf"),
    },
    thumbnailOverride: {
      createThumbnailUploadUrl: ref(
        "card/thumbnailOverride:createThumbnailUploadUrl"
      ),
      resetLinkThumbnail: ref("card/thumbnailOverride:resetLinkThumbnail"),
      setLinkThumbnail: ref("card/thumbnailOverride:setLinkThumbnail"),
      undoThumbnailChange: ref("card/thumbnailOverride:undoThumbnailChange"),
    },
    vaultSetup: {
      getVaultSetup: ref("card/vaultSetup:getVaultSetup"),
    },
  },
  cards: {
    bulkUpdateCards: ref("cards:bulkUpdateCards"),
    createCard: ref("cards:createCard"),
    createCardWithOutcome: ref("cards:createCardWithOutcome"),
    emptyTrash: ref("cards:emptyTrash"),
    finalizeUploadedCard: ref("cards:finalizeUploadedCard"),
    findDuplicateCard: ref("cards:findDuplicateCard"),
    getCard: ref("cards:getCard"),
    getCardBacklinks: ref("cards:getCardBacklinks"),
    getCardByUrlId: ref("cards:getCardByUrlId"),
    getCardLinkTargets: ref("cards:getCardLinkTargets"),
    getCards: ref("cards:getCards"),
    getFileDownloadUrl: ref("cards:getFileDownloadUrl"),
    getPinnedCards: ref("cards:getPinnedCards"),
    listTopSites: ref("cards:listTopSites"),
    permanentDeleteCard: ref("cards:permanentDeleteCard"),
    refreshCardMediaUrl: ref("cards:refreshCardMediaUrl"),
    reorderPinnedCards: ref("cards:reorderPinnedCards"),
    reprocessCard: ref("cards:reprocessCard"),
    searchCardLinkSuggestions: ref("cards:searchCardLinkSuggestions"),
    searchCards: ref("cards:searchCards"),
    searchCardsPaginated: ref("cards:searchCardsPaginated"),
    searchMobileCardSummariesPaginated: ref(
      "cards:searchMobileCardSummariesPaginated"
    ),
    setCardPinned: ref("cards:setCardPinned"),
    similarAnchorSummary: ref("cards:similarAnchorSummary"),
    trashCount: ref("cards:trashCount"),
    updateCardField: ref("cards:updateCardField"),
    uploadAndCreateCard: ref("cards:uploadAndCreateCard"),
    viewHasHiddenCards: ref("cards:viewHasHiddenCards"),
  },
  dataExport: {
    cancelExport: ref("dataExport:cancelExport"),
    getExportDownloadUrl: ref("dataExport:getExportDownloadUrl"),
    getLatestExport: ref("dataExport:getLatestExport"),
    startExport: ref("dataExport:startExport"),
  },
  dataImport: {
    getImportFailureSamples: ref("dataImport:getImportFailureSamples"),
    getLatestImport: ref("dataImport:getLatestImport"),
    recordImportPart: ref("dataImport:recordImportPart"),
  },
  fileUploads: {
    completeMultipartUpload: ref("fileUploads:completeMultipartUpload"),
    prepareMultipartUpload: ref("fileUploads:prepareMultipartUpload"),
    recordMultipartPart: ref("fileUploads:recordMultipartPart"),
  },
  folders: {
    addCardsToFolder: ref("folders:addCardsToFolder"),
    createFolder: ref("folders:createFolder"),
    deleteFolder: ref("folders:deleteFolder"),
    getFolder: ref("folders:getFolder"),
    getFolderRuleRun: ref("folders:getFolderRuleRun"),
    listFolders: ref("folders:listFolders"),
    previewFolderRule: ref("folders:previewFolderRule"),
    removeCardsFromFolder: ref("folders:removeCardsFromFolder"),
    restoreFolder: ref("folders:restoreFolder"),
    setCardFolders: ref("folders:setCardFolders"),
    undoFolderRuleRun: ref("folders:undoFolderRuleRun"),
    updateFolder: ref("folders:updateFolder"),
  },
  highlight: {
    highlights: {
      create: ref("highlight/highlights:create"),
      listForCard: ref("highlight/highlights:listForCard"),
      remove: ref("highlight/highlights:remove"),
      updateNote: ref("highlight/highlights:updateNote"),
    },
  },
  importUpload: {
    cancelImport: ref("importUpload:cancelImport"),
    completeImportUpload: ref("importUpload:completeImportUpload"),
    createImportUpload: ref("importUpload:createImportUpload"),
    getImportReportUrl: ref("importUpload:getImportReportUrl"),
    resumeImportUpload: ref("importUpload:resumeImportUpload"),
  },
  inbound: {
    settings: {
      disable: ref("inbound/settings:disable"),
      enable: ref("inbound/settings:enable"),
      getMine: ref("inbound/settings:getMine"),
    },
  },
  search: {
    relevanceActions: {
      requestRelevanceScores: ref(
        "search/relevanceActions:requestRelevanceScores"
      ),
    },
    semanticActions: {
      requestSemanticResults: ref(
        "search/semanticActions:requestSemanticResults"
      ),
    },
  },
  securitySessions: {
    listAuthkitSessions: ref("securitySessions:listAuthkitSessions"),
    revokeAuthkitSession: ref("securitySessions:revokeAuthkitSession"),
    revokeOtherAuthkitSessions: ref(
      "securitySessions:revokeOtherAuthkitSessions"
    ),
  },
  settings: {
    preferences: {
      getPreferences: ref("settings/preferences:getPreferences"),
      setLocale: ref("settings/preferences:setLocale"),
    },
  },
  tags: {
    getLatestTagOperation: ref("tags:getLatestTagOperation"),
    getTagOperation: ref("tags:getTagOperation"),
    listTagSummary: ref("tags:listTagSummary"),
    requestTagSummary: ref("tags:requestTagSummary"),
    startTagOperation: ref("tags:startTagOperation"),
  },
  workosBootstrap: {
    ensureUserWithSignup: ref("workosBootstrap:ensureUserWithSignup"),
  },
  workosConsents: {
    disconnectConnection: ref("workosConsents:disconnectConnection"),
    listConnections: ref("workosConsents:listConnections"),
  },
} as const;
