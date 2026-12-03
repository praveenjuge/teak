import * as apiKeys from "@teak/convex/apiKeys";
import * as auth from "@teak/convex/auth";
import * as billing from "@teak/convex/billing";
import * as cardCardLinks from "@teak/convex/card/cardLinks";
import * as cardDocumentText from "@teak/convex/card/documentText";
import * as cardEmptyTrash from "@teak/convex/card/emptyTrash";
import * as cardFindDuplicateCard from "@teak/convex/card/findDuplicateCard";
import * as cardGetFileUrl from "@teak/convex/card/getFileUrl";
import * as cardLinkCheck from "@teak/convex/card/linkCheck";
import * as cardLinkedPdfs from "@teak/convex/card/linkedPdfs";
import * as cardPasteLinks from "@teak/convex/card/pasteLinks";
import * as cardSearchDocuments from "@teak/convex/card/searchDocuments";
import * as cardTextContents from "@teak/convex/card/textContents";
import * as cardVaultSetup from "@teak/convex/card/vaultSetup";
import * as cards from "@teak/convex/cards";
import * as dataExport from "@teak/convex/dataExport";
import * as dataImport from "@teak/convex/dataImport";
import * as folderFolders from "@teak/convex/folder/folders";
import * as folderRules from "@teak/convex/folder/rules";
import * as folders from "@teak/convex/folders";
import * as highlightHighlights from "@teak/convex/highlight/highlights";
import * as inboundSettings from "@teak/convex/inbound/settings";
import * as publicApiCards from "@teak/convex/publicApi/cards";
import * as publicApiCardsForUser from "@teak/convex/publicApi/cardsForUser";
import * as publicApiFolders from "@teak/convex/publicApi/folders";
import * as publicApiHighlights from "@teak/convex/publicApi/highlights";
import * as publicApiMe from "@teak/convex/publicApi/me";
import * as publicApiTags from "@teak/convex/publicApi/tags";
import * as publicApiTombstones from "@teak/convex/publicApiTombstones";
import * as searchRelevanceActions from "@teak/convex/search/relevanceActions";
import * as searchRelevanceCache from "@teak/convex/search/relevanceCache";
import * as searchSemanticActions from "@teak/convex/search/semanticActions";
import * as searchSemanticCache from "@teak/convex/search/semanticCache";
import * as securitySessions from "@teak/convex/securitySessions";
import * as settingsPreferences from "@teak/convex/settings/preferences";
import * as tagTagListing from "@teak/convex/tag/tagListing";
import * as tagTagOperations from "@teak/convex/tag/tagOperations";
import * as tagTagSummary from "@teak/convex/tag/tagSummary";
import * as tags from "@teak/convex/tags";
import * as workosIdentity from "@teak/convex/workos/identity";
import * as workosConsents from "@teak/convex/workosConsents";

// The Convex modules whose functions teak-api runs, by their path in
// packages/convex, as function names spell them ("card/getFileUrl:..."):
// every app API read, the queries the `/v1` reads run, and what those call
// through `ctx.runQuery`. A function outside these answers "not served",
// which a shadow read records, so a read that reaches further shows up.

const MODULES: Record<string, Record<string, unknown>> = {
  apiKeys,
  auth,
  billing,
  "card/cardLinks": cardCardLinks,
  "card/documentText": cardDocumentText,
  "card/emptyTrash": cardEmptyTrash,
  "card/findDuplicateCard": cardFindDuplicateCard,
  "card/getFileUrl": cardGetFileUrl,
  "card/linkCheck": cardLinkCheck,
  "card/linkedPdfs": cardLinkedPdfs,
  "card/pasteLinks": cardPasteLinks,
  "card/searchDocuments": cardSearchDocuments,
  "card/textContents": cardTextContents,
  "card/vaultSetup": cardVaultSetup,
  cards,
  dataExport,
  dataImport,
  "folder/folders": folderFolders,
  "folder/rules": folderRules,
  folders,
  "highlight/highlights": highlightHighlights,
  "inbound/settings": inboundSettings,
  "publicApi/cards": publicApiCards,
  "publicApi/cardsForUser": publicApiCardsForUser,
  "publicApi/folders": publicApiFolders,
  "publicApi/highlights": publicApiHighlights,
  "publicApi/me": publicApiMe,
  "publicApi/tags": publicApiTags,
  publicApiTombstones,
  "search/relevanceActions": searchRelevanceActions,
  "search/relevanceCache": searchRelevanceCache,
  "search/semanticActions": searchSemanticActions,
  "search/semanticCache": searchSemanticCache,
  securitySessions,
  "settings/preferences": settingsPreferences,
  "tag/tagListing": tagTagListing,
  "tag/tagOperations": tagTagOperations,
  "tag/tagSummary": tagTagSummary,
  tags,
  "workos/identity": workosIdentity,
  workosConsents,
};

export type FunctionKind = "action" | "mutation" | "query";

/** A registered Convex function, as `convex/server` builds one. */
export interface RegisteredFunction {
  exportArgs: () => string;
  invokeAction?: (requestId: string, argsJson: string) => Promise<string>;
  invokeQuery?: (argsJson: string) => Promise<string>;
  isAction?: boolean;
  isMutation?: boolean;
  isQuery?: boolean;
}

/** Thrown for a function teak-api doesn't run (yet). */
export class UnservedFunctionError extends Error {
  constructor(name: string, why: string) {
    super(`teak-api doesn't run ${name}: ${why}`);
    this.name = "UnservedFunctionError";
  }
}

/** "card/getFileUrl:getFileDownloadUrl" → that registered function. */
export const functionNamed = (
  name: string,
  kind: FunctionKind
): RegisteredFunction => {
  const [path = "", exportName = "default"] = name.split(":");
  const fn = MODULES[path]?.[exportName] as RegisteredFunction | undefined;
  if (!fn?.exportArgs) {
    throw new UnservedFunctionError(
      name,
      "its module isn't in teak-api's registry"
    );
  }
  const kinds: [FunctionKind, boolean | undefined][] = [
    ["query", fn.isQuery],
    ["mutation", fn.isMutation],
    ["action", fn.isAction],
  ];
  const actual = kinds.find(([, is]) => is)?.[0] ?? null;
  if (actual !== kind) {
    throw new Error(`${name} is a ${actual ?? "non-function"}, not a ${kind}`);
  }
  return fn;
};
