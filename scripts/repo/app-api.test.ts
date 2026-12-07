import { describe, expect, test } from "bun:test";
import { join, relative } from "node:path";
import { api } from "@teak/shared/appApi";
import {
  APP_API_FUNCTIONS,
  type AppApiFunctionName,
  type AppApiKind,
  appApiFunctionFor,
  appApiOperationId,
  appApiPath,
} from "@teak/shared/appApiContract";

// The app API (packages/shared/appApiContract.ts) must take every function
// the web, Apple and Android apps call, and only those, plus the ones builds
// already shipped still call.

const REPO = join(import.meta.dir, "../..");
const WEB_SOURCE = join(REPO, "apps/web/src");
const NATIVE_FUNCTION_FILES: string[] = [];
// What the Apple and Android builds in the stores call: the app API stays a
// compatibility layer for them until new builds ship on /v1 and the forced
// update floor (`minimumAppVersions`) passes the old ones.
const SHIPPED_NATIVE_FUNCTIONS = [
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
];
// What web pages opened before the web moved to /v1 still call, until they
// reload. They go once that deploy is live.
const OPEN_WEB_PAGE_FUNCTIONS = [
  "apiKeys:createUserApiKey",
  "apiKeys:listUserApiKeys",
  "apiKeys:revokeAllUserApiKeys",
  "apiKeys:revokeUserApiKey",
  "apiKeys:rotateUserApiKey",
  "auth:getAuthUser",
  "auth:getCardCreationStatus",
  "billing:createCheckoutLink",
  "billing:createCustomerPortal",
  "billing:getBillingStatus",
  "billing:getSubscriptionStatus",
  "card/linkCheck:checkCardLinkForOpen",
  "card/linkCheck:getLinkCheck",
  "card/pasteLinks:getLinkPaste",
  "card/pasteLinks:startLinkPaste",
  "card/saveLinkedPdf:saveLinkedPdf",
  "card/thumbnailOverride:createThumbnailUploadUrl",
  "card/thumbnailOverride:resetLinkThumbnail",
  "card/thumbnailOverride:setLinkThumbnail",
  "card/thumbnailOverride:undoThumbnailChange",
  "card/vaultSetup:getVaultSetup",
  "cards:createCardWithOutcome",
  "cards:getCardByUrlId",
  "cards:getCards",
  "cards:getFileDownloadUrl",
  "cards:getPinnedCards",
  "cards:listTopSites",
  "cards:refreshCardMediaUrl",
  "cards:reorderPinnedCards",
  "cards:searchCards",
  "cards:searchCardsPaginated",
  "cards:setCardPinned",
  "dataExport:cancelExport",
  "dataExport:getExportDownloadUrl",
  "dataExport:getLatestExport",
  "dataExport:startExport",
  "dataImport:getImportFailureSamples",
  "dataImport:getLatestImport",
  "dataImport:recordImportPart",
  "fileUploads:completeMultipartUpload",
  "fileUploads:prepareMultipartUpload",
  "fileUploads:recordMultipartPart",
  "folders:getFolderRuleRun",
  "folders:previewFolderRule",
  "folders:undoFolderRuleRun",
  "highlight/highlights:create",
  "highlight/highlights:listForCard",
  "highlight/highlights:remove",
  "highlight/highlights:updateNote",
  "importUpload:cancelImport",
  "importUpload:completeImportUpload",
  "importUpload:createImportUpload",
  "importUpload:getImportReportUrl",
  "importUpload:resumeImportUpload",
  "inbound/settings:disable",
  "inbound/settings:enable",
  "inbound/settings:getMine",
  "search/relevanceActions:requestRelevanceScores",
  "securitySessions:listAuthkitSessions",
  "securitySessions:revokeOtherAuthkitSessions",
  "tags:getLatestTagOperation",
  "workosConsents:disconnectConnection",
  "workosConsents:listConnections",
];
const NATIVE_FUNCTION = /AppFunction[^(\n]*\("([\w/]+:\w+)"/g;
// `api.card.linkCheck.getLinkCheck` → "card/linkCheck:getLinkCheck". Other
// objects named `api` (the CSS highlight registry) name no function, so only
// names the shared `api` references hold count.
const WEB_REFERENCE = /\bapi\.([\w.]+)/g;

const referenceNames = (node: unknown): string[] =>
  typeof node === "string"
    ? [node]
    : Object.values(node as Record<string, unknown>).flatMap(referenceNames);
const API_REFERENCES = new Set(referenceNames(api));

const appCalls = async (): Promise<Map<string, string>> => {
  const calls = new Map<string, string>();
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan({
    absolute: true,
    cwd: WEB_SOURCE,
  })) {
    for (const [, path = ""] of (await Bun.file(file).text()).matchAll(
      WEB_REFERENCE
    )) {
      const parts = path.split(".");
      const name = `${parts.slice(0, -1).join("/")}:${parts.at(-1)}`;
      if (parts.length > 1 && API_REFERENCES.has(name)) {
        calls.set(name, relative(REPO, file));
      }
    }
  }
  for (const file of NATIVE_FUNCTION_FILES) {
    for (const [, name = ""] of (
      await Bun.file(join(REPO, file)).text()
    ).matchAll(NATIVE_FUNCTION)) {
      calls.set(name, file);
    }
  }
  return calls;
};

const functions = Object.entries(APP_API_FUNCTIONS) as [
  AppApiFunctionName,
  AppApiKind,
][];
const names = functions.map(([name]) => name);

describe("app API", () => {
  test("takes every function the apps call, and only those", async () => {
    const calls = await appCalls();
    const missing = [...calls]
      .filter(([name]) => !names.includes(name as AppApiFunctionName))
      .map(([name, file]) => `${name} (called in ${file})`);
    const kept = new Set([
      ...SHIPPED_NATIVE_FUNCTIONS,
      ...OPEN_WEB_PAGE_FUNCTIONS,
    ]);
    const uncalled = names.filter(
      (name) => !(calls.has(name) || kept.has(name))
    );
    expect({ missing, uncalled }).toEqual({ missing: [], uncalled: [] });
  });

  test("routes each path to its own function", () => {
    expect(new Set(names.map(appApiPath)).size).toBe(names.length);
    expect(new Set(names.map(appApiOperationId)).size).toBe(names.length);
    for (const [name, kind] of functions) {
      expect(appApiFunctionFor(appApiPath(name))).toEqual({ kind, name });
    }
    expect(appApiFunctionFor("/app/cards")).toBeNull();
    expect(appApiFunctionFor("/app/cards/getCard/")).toBeNull();
  });
});
