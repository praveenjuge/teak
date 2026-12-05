/**
 * The app API: the private HTTP routes the Teak web, Apple and Android apps
 * use instead of the Convex client. Each route runs one public Convex
 * function with the caller's AuthKit session, so it takes and returns the
 * same values the function does: `POST /app/<module>/<name>` with the
 * function's arguments as the JSON body, answered with its result.
 *
 * Every function an app calls is listed here, and nothing else;
 * `scripts/repo/app-api.test.ts` checks the list against the apps' call
 * sites and each kind against the function itself. The OpenAPI document
 * generated from these functions' validators is
 * `packages/convex/appApi/openapi.json`
 * (`bun --no-env-file run scripts/app-api/openapi.ts` writes it).
 */

export type AppApiKind = "action" | "mutation" | "query";

/** Every Convex function the apps call, by its function name, with its kind. */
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
  "workosBootstrap:ensureUser": "mutation",
  "workosBootstrap:ensureUserWithSignup": "mutation",
  "workosConsents:disconnectConnection": "action",
  "workosConsents:listConnections": "query",
} as const satisfies Record<string, AppApiKind>;

export type AppApiFunctionName = keyof typeof APP_API_FUNCTIONS;

export const APP_API_PATH_PREFIX = "/app/";

/** "card/linkCheck:getLinkCheck" → "/app/card/linkCheck/getLinkCheck". */
export const appApiPath = (name: AppApiFunctionName): string =>
  `${APP_API_PATH_PREFIX}${name.replace(":", "/")}`;

/**
 * "card/linkCheck:getLinkCheck" → "cardLinkCheckGetLinkCheck", the
 * operation's OpenAPI `operationId`.
 */
export const appApiOperationId = (name: AppApiFunctionName): string => {
  const [first = "", ...rest] = name.split(/[/:]/);
  return (
    first +
    rest.map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join("")
  );
};

export interface AppApiFunction {
  kind: AppApiKind;
  name: AppApiFunctionName;
}

const FUNCTIONS_BY_PATH = new Map<string, AppApiFunction>(
  (Object.entries(APP_API_FUNCTIONS) as [AppApiFunctionName, AppApiKind][]).map(
    ([name, kind]) => [appApiPath(name), { kind, name }]
  )
);

/** The function a request path runs, or null when no route takes it. */
export const appApiFunctionFor = (pathname: string): AppApiFunction | null =>
  FUNCTIONS_BY_PATH.get(pathname) ?? null;
