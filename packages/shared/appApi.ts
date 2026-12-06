// References to the app API and workflow RPC functions, by name.
//
// A reference is the function's name (`"cards:getCards"`): the route the
// app API serves it on (`POST /app/cards/getCards`) and the name the
// workflow RPC gateway runs. Its type carries the function's kind,
// arguments and result.

import type { AppFunctions } from "./appFunctions";
import type { RpcFunctions } from "./rpcFunctions";

type Functions = AppFunctions & RpcFunctions;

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
    ensureUser: ref("workosBootstrap:ensureUser"),
    ensureUserWithSignup: ref("workosBootstrap:ensureUserWithSignup"),
  },
  workosConsents: {
    disconnectConnection: ref("workosConsents:disconnectConnection"),
    listConnections: ref("workosConsents:listConnections"),
  },
} as const;

/** The workflow RPC's functions, which the Core Worker calls on teak-api. */
export const rpc = {
  accountDeletion: {
    beginAccountDataDeletion: ref("accountDeletion:beginAccountDataDeletion"),
    removeAccountCardUsage: ref("accountDeletion:removeAccountCardUsage"),
  },
  accountDeletionActions: {
    runStage: ref("accountDeletionActions:runStage"),
  },
  accountDeletionData: {
    ancillaryPage: ref("accountDeletionData:ancillaryPage"),
    cancelJobsPage: ref("accountDeletionData:cancelJobsPage"),
    checkpointStorageBatch: ref("accountDeletionData:checkpointStorageBatch"),
    checkpointWriters: ref("accountDeletionData:checkpointWriters"),
    prepareStorageBatch: ref("accountDeletionData:prepareStorageBatch"),
  },
  accountDeletionJobs: {
    advance: ref("accountDeletionJobs:advance"),
    finalize: ref("accountDeletionJobs:finalize"),
    getState: ref("accountDeletionJobs:getState"),
    recordFailure: ref("accountDeletionJobs:recordFailure"),
  },
  ai: {
    backfill: {
      claimAiBackfillCards: ref("ai/backfill:claimAiBackfillCards"),
      releaseAiBackfillCards: ref("ai/backfill:releaseAiBackfillCards"),
    },
    mutations: {
      updateCardProcessing: ref("ai/mutations:updateCardProcessing"),
    },
  },
  card: {
    articleText: {
      markArticleStage: ref("card/articleText:markArticleStage"),
      recordNoArticle: ref("card/articleText:recordNoArticle"),
      saveArticleSummary: ref("card/articleText:saveArticleSummary"),
      saveArticleText: ref("card/articleText:saveArticleText"),
    },
    documentText: {
      saveDocumentText: ref("card/documentText:saveDocumentText"),
    },
    pasteLinks: {
      sweepFinishedLinkPastes: ref("card/pasteLinks:sweepFinishedLinkPastes"),
    },
    processingRpc: {
      getCardForProcessing: ref("card/processingRpc:getCardForProcessing"),
      markStagesInProgress: ref("card/processingRpc:markStagesInProgress"),
    },
    trashCleanup: {
      cleanupDeletedCard: ref("card/trashCleanup:cleanupDeletedCard"),
      getCardsPendingCleanup: ref("card/trashCleanup:getCardsPendingCleanup"),
    },
  },
  dataExport: {
    completeExport: ref("dataExport:completeExport"),
    expireJob: ref("dataExport:expireJob"),
    failExport: ref("dataExport:failExport"),
    findExpiredReadyJobs: ref("dataExport:findExpiredReadyJobs"),
    getExportCardsByIds: ref("dataExport:getExportCardsByIds"),
    getExportFolderNames: ref("dataExport:getExportFolderNames"),
    getExportHighlights: ref("dataExport:getExportHighlights"),
    getExportSnapshotPage: ref("dataExport:getExportSnapshotPage"),
    isCancelRequested: ref("dataExport:isCancelRequested"),
    markRunning: ref("dataExport:markRunning"),
    recordExportProgress: ref("dataExport:recordExportProgress"),
  },
  dataImport: {
    expireAbandonedUpload: ref("dataImport:expireAbandonedUpload"),
    findExpiredUploads: ref("dataImport:findExpiredUploads"),
    finishJob: ref("dataImport:finishJob"),
    getFailureReportRows: ref("dataImport:getFailureReportRows"),
    getWorkflowJob: ref("dataImport:getWorkflowJob"),
    setPhase: ref("dataImport:setPhase"),
  },
  embedding: {
    state: {
      accountEmbeddingsPage: ref("embedding/state:accountEmbeddingsPage"),
      forgetAccountEmbeddings: ref("embedding/state:forgetAccountEmbeddings"),
    },
    sweep: {
      sweepVectorLedger: ref("embedding/sweep:sweepVectorLedger"),
    },
  },
  fileUploads: {
    deleteSession: ref("fileUploads:deleteSession"),
    findExpiredSessions: ref("fileUploads:findExpiredSessions"),
  },
  folder: {
    rules: {
      deleteExpiredFolderRuleRuns: ref(
        "folder/rules:deleteExpiredFolderRuleRuns"
      ),
    },
  },
  import: {
    sourceVersion: {
      bind: ref("import/sourceVersion:bind"),
    },
    staging: {
      createBatch: ref("import/staging:createBatch"),
      recordFailures: ref("import/staging:recordFailures"),
      recordPage: ref("import/staging:recordPage"),
    },
  },
  inbound: {
    ingest: {
      pruneReceipts: ref("inbound/ingest:pruneReceipts"),
    },
  },
  linkMetadata: {
    getCardForLinkFetch: ref("linkMetadata:getCardForLinkFetch"),
    getCardForScreenshot: ref("linkMetadata:getCardForScreenshot"),
    updateCardMetadata: ref("linkMetadata:updateCardMetadata"),
    updateCardPreviewImage: ref("linkMetadata:updateCardPreviewImage"),
    updateCardScreenshot: ref("linkMetadata:updateCardScreenshot"),
  },
  operationalRetention: {
    startIdempotencyCleanup: ref(
      "operationalRetention:startIdempotencyCleanup"
    ),
  },
  publicApiTombstones: {
    pruneExpiredCardTombstones: ref(
      "publicApiTombstones:pruneExpiredCardTombstones"
    ),
  },
  search: {
    relevanceCache: {
      cleanupExpired: ref("search/relevanceCache:cleanupExpired"),
    },
    semanticCache: {
      cleanupExpired: ref("search/semanticCache:cleanupExpired"),
    },
  },
  storage: {
    orphanSweep: {
      listPrefix: ref("storage/orphanSweep:listPrefix"),
      logOrphanReport: ref("storage/orphanSweep:logOrphanReport"),
      pageNonCardReferencedKeys: ref(
        "storage/orphanSweep:pageNonCardReferencedKeys"
      ),
      pageSweepCards: ref("storage/orphanSweep:pageSweepCards"),
    },
    ownership: {
      registerObject: ref("storage/ownership:registerObject"),
    },
  },
  workflowDispatch: {
    complete: ref("workflowDispatch:complete"),
    listStale: ref("workflowDispatch:listStale"),
    markReconciled: ref("workflowDispatch:markReconciled"),
    pruneFinished: ref("workflowDispatch:pruneFinished"),
  },
  workflows: {
    aiMetadata: {
      mutations: {
        updateCardAI: ref("workflows/aiMetadata/mutations:updateCardAI"),
        updateCardColors: ref(
          "workflows/aiMetadata/mutations:updateCardColors"
        ),
      },
    },
    steps: {
      archive: {
        mutations: {
          markPageArchiveStage: ref(
            "workflows/steps/archive/mutations:markPageArchiveStage"
          ),
          recordPageArchive: ref(
            "workflows/steps/archive/mutations:recordPageArchive"
          ),
        },
      },
      categorization: {
        mutations: {
          takeArxivSlot: ref(
            "workflows/steps/categorization/mutations:takeArxivSlot"
          ),
          updateCategorization: ref(
            "workflows/steps/categorization/mutations:updateCategorization"
          ),
        },
      },
      classificationMutations: {
        recordClassification: ref(
          "workflows/steps/classificationMutations:recordClassification"
        ),
      },
      podcast: {
        mutations: {
          takePodcastTranscriptSlot: ref(
            "workflows/steps/podcast/mutations:takePodcastTranscriptSlot"
          ),
          trackPodcastAudio: ref(
            "workflows/steps/podcast/mutations:trackPodcastAudio"
          ),
        },
      },
      renderables: {
        mutations: {
          markCardRenderablesFailed: ref(
            "workflows/steps/renderables/mutations:markCardRenderablesFailed"
          ),
          updateCardFileMetadata: ref(
            "workflows/steps/renderables/mutations:updateCardFileMetadata"
          ),
          updateCardFilePreview: ref(
            "workflows/steps/renderables/mutations:updateCardFilePreview"
          ),
          updateCardMediaFacts: ref(
            "workflows/steps/renderables/mutations:updateCardMediaFacts"
          ),
          updateCardThumbnail: ref(
            "workflows/steps/renderables/mutations:updateCardThumbnail"
          ),
        },
      },
    },
  },
} as const;
