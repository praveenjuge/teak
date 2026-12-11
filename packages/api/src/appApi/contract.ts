/**
 * The app API: the private HTTP routes Apple and Android builds older than
 * 1.1.0 call on the backend (newer builds and the web call `/v1`). Each route
 * runs one function with the caller's AuthKit session:
 * `POST /app/<module>/<name>` with the function's arguments as the JSON body,
 * answered with its result.
 *
 * `APP_API_FUNCTIONS` names every backend function and its kind; `/v1`
 * operations run many of them too (`reads/v1/appBacked.ts`,
 * `writes/v1/appBacked.ts`). Only `APP_API_ROUTES`, what those store builds
 * call, is served on `/app/*`; it goes once the forced update floor
 * (`minimumAppVersions`) passes them.
 */

export type AppApiKind = "action" | "mutation" | "query";

/** Every backend function, by its function name, with its kind. */
export const APP_API_FUNCTIONS = {
  "accountDeletion:deleteMyAccount": "mutation",
  "apiKeys:createUserApiKey": "mutation",
  "apiKeys:listUserApiKeys": "query",
  "apiKeys:revokeAllUserApiKeys": "mutation",
  "apiKeys:revokeUserApiKey": "mutation",
  "apiKeys:rotateUserApiKey": "mutation",
  "auth:getAuthMode": "query",
  "auth:getAuthUser": "query",
  "auth:getCardCreationStatus": "query",
  "auth:getCurrentUser": "query",
  "billing:createCheckoutLink": "action",
  "billing:createCustomerPortal": "action",
  "billing:getBillingStatus": "query",
  "billing:getSubscriptionStatus": "query",
  "card/linkCheck:checkCardLinkForOpen": "action",
  "card/linkCheck:getLinkCheck": "query",
  "card/pasteLinks:getLinkPaste": "query",
  "card/pasteLinks:startLinkPaste": "mutation",
  "card/saveLinkedPdf:saveLinkedPdf": "action",
  "card/thumbnailOverride:createThumbnailUploadUrl": "mutation",
  "card/thumbnailOverride:resetLinkThumbnail": "mutation",
  "card/thumbnailOverride:setLinkThumbnail": "action",
  "card/thumbnailOverride:undoThumbnailChange": "mutation",
  "card/vaultSetup:getVaultSetup": "query",
  "cards:bulkUpdateCards": "mutation",
  "cards:createCard": "mutation",
  "cards:createCardWithOutcome": "mutation",
  "cards:emptyTrash": "mutation",
  "cards:finalizeUploadedCard": "action",
  "cards:findDuplicateCard": "query",
  "cards:getCard": "query",
  "cards:getCardBacklinks": "query",
  "cards:getCardByUrlId": "query",
  "cards:getCardLinkTargets": "query",
  "cards:getCards": "query",
  "cards:getFileDownloadUrl": "query",
  "cards:getPinnedCards": "query",
  "cards:listTopSites": "query",
  "cards:permanentDeleteCard": "mutation",
  "cards:refreshCardMediaUrl": "action",
  "cards:reorderPinnedCards": "mutation",
  "cards:reprocessCard": "mutation",
  "cards:searchCardLinkSuggestions": "query",
  "cards:searchCards": "query",
  "cards:searchCardsPaginated": "query",
  "cards:searchMobileCardSummariesPaginated": "query",
  "cards:setCardPinned": "mutation",
  "cards:similarAnchorSummary": "query",
  "cards:trashCount": "query",
  "cards:updateCardField": "mutation",
  "cards:uploadAndCreateCard": "mutation",
  "cards:viewHasHiddenCards": "query",
  "dataExport:cancelExport": "mutation",
  "dataExport:getExportDownloadUrl": "action",
  "dataExport:getLatestExport": "query",
  "dataExport:startExport": "mutation",
  "dataImport:getImportFailureSamples": "query",
  "dataImport:getLatestImport": "query",
  "dataImport:recordImportPart": "mutation",
  "fileUploads:completeMultipartUpload": "action",
  "fileUploads:prepareMultipartUpload": "action",
  "fileUploads:recordMultipartPart": "mutation",
  "folders:addCardsToFolder": "mutation",
  "folders:createFolder": "mutation",
  "folders:deleteFolder": "mutation",
  "folders:getFolder": "query",
  "folders:getFolderRuleRun": "query",
  "folders:listFolders": "query",
  "folders:previewFolderRule": "query",
  "folders:removeCardsFromFolder": "mutation",
  "folders:restoreFolder": "mutation",
  "folders:setCardFolders": "mutation",
  "folders:undoFolderRuleRun": "mutation",
  "folders:updateFolder": "mutation",
  "highlight/highlights:create": "mutation",
  "highlight/highlights:listForCard": "query",
  "highlight/highlights:remove": "mutation",
  "highlight/highlights:updateNote": "mutation",
  "importUpload:cancelImport": "action",
  "importUpload:completeImportUpload": "action",
  "importUpload:createImportUpload": "action",
  "importUpload:getImportReportUrl": "action",
  "importUpload:resumeImportUpload": "action",
  "inbound/settings:disable": "mutation",
  "inbound/settings:enable": "mutation",
  "inbound/settings:getMine": "query",
  "search/relevanceActions:requestRelevanceScores": "action",
  "search/semanticActions:requestSemanticResults": "action",
  "securitySessions:listAuthkitSessions": "action",
  "securitySessions:revokeAuthkitSession": "action",
  "securitySessions:revokeOtherAuthkitSessions": "action",
  "settings/preferences:getPreferences": "query",
  "settings/preferences:setLocale": "mutation",
  "tags:getLatestTagOperation": "query",
  "tags:getTagOperation": "query",
  "tags:listTagSummary": "query",
  "tags:requestTagSummary": "mutation",
  "tags:startTagOperation": "mutation",
  "workosBootstrap:ensureUserWithSignup": "mutation",
  "workosConsents:disconnectConnection": "action",
  "workosConsents:listConnections": "query",
} as const satisfies Record<string, AppApiKind>;

export type AppApiFunctionName = keyof typeof APP_API_FUNCTIONS;

/** The functions served on `/app/*`: what pre-1.1.0 store builds call. */
export const APP_API_ROUTES = [
  "accountDeletion:deleteMyAccount",
  "auth:getAuthMode",
  "auth:getCurrentUser",
  "cards:bulkUpdateCards",
  "cards:createCard",
  "cards:emptyTrash",
  "cards:finalizeUploadedCard",
  "cards:findDuplicateCard",
  "cards:getCard",
  "cards:getCardBacklinks",
  "cards:getCardLinkTargets",
  "cards:permanentDeleteCard",
  "cards:reprocessCard",
  "cards:searchCardLinkSuggestions",
  "cards:searchMobileCardSummariesPaginated",
  "cards:similarAnchorSummary",
  "cards:trashCount",
  "cards:updateCardField",
  "cards:uploadAndCreateCard",
  "cards:viewHasHiddenCards",
  "folders:addCardsToFolder",
  "folders:createFolder",
  "folders:deleteFolder",
  "folders:getFolder",
  "folders:listFolders",
  "folders:removeCardsFromFolder",
  "folders:restoreFolder",
  "folders:setCardFolders",
  "folders:updateFolder",
  "search/semanticActions:requestSemanticResults",
  "securitySessions:revokeAuthkitSession",
  "settings/preferences:getPreferences",
  "settings/preferences:setLocale",
  "tags:getTagOperation",
  "tags:listTagSummary",
  "tags:requestTagSummary",
  "tags:startTagOperation",
  "workosBootstrap:ensureUserWithSignup",
] as const satisfies readonly AppApiFunctionName[];

export const APP_API_PATH_PREFIX = "/app/";

/** "card/linkCheck:getLinkCheck" → "/app/card/linkCheck/getLinkCheck". */
export const appApiPath = (name: AppApiFunctionName): string =>
  `${APP_API_PATH_PREFIX}${name.replace(":", "/")}`;

export interface AppApiFunction {
  kind: AppApiKind;
  name: AppApiFunctionName;
}

const FUNCTIONS_BY_PATH = new Map<string, AppApiFunction>(
  APP_API_ROUTES.map((name) => [
    appApiPath(name),
    { kind: APP_API_FUNCTIONS[name], name },
  ])
);

/** The function a request path runs, or null when no route takes it. */
export const appApiFunctionFor = (pathname: string): AppApiFunction | null =>
  FUNCTIONS_BY_PATH.get(pathname) ?? null;
