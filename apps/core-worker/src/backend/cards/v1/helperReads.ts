import { appBackedRead } from "../../reads/v1/appBacked";
import { type V1Reads, v1Json } from "../../reads/v1/envelope";

// The `/v1` reads behind Teak's app screens (`@teak/api/schemas/cardHelpers`
// and `transfers`),
// each run by its app read's handler. All are `access: "session"`.

const notFound = (error: string) => v1Json(404, { code: "NOT_FOUND", error });

export const CARD_HELPER_V1_READS: V1Reads = {
  getVaultSetup: appBackedRead("card/vaultSetup:getVaultSetup", {
    output: (setup) =>
      v1Json(
        200,
        setup === null
          ? { status: "ready", startedAt: null }
          : {
              status: "running",
              startedAt: (setup as { startedAt: number }).startedAt,
            }
      ),
  }),

  getTrashCount: appBackedRead("cards:trashCount"),

  listTopSites: appBackedRead("cards:listTopSites", {
    input: (call) => {
      const limit = call.query.get("limit");
      return limit === null ? {} : { limit: Number(limit) };
    },
    output: (items) => v1Json(200, { items }),
  }),

  getHiddenCards: appBackedRead("cards:viewHasHiddenCards", {
    input: (call) => ({
      ...(call.query.has("view") ? { view: call.query.get("view") } : {}),
      ...(call.query.has("folder")
        ? { folderId: call.query.get("folder") }
        : {}),
    }),
    output: (hidden) => v1Json(200, { hidden }),
  }),

  listCardLinkSuggestions: appBackedRead("cards:searchCardLinkSuggestions", {
    input: (call) => ({
      query: call.query.get("q") ?? "",
      ...(call.query.has("exclude")
        ? { excludeCardId: call.query.get("exclude") }
        : {}),
    }),
    output: (items) => v1Json(200, { items }),
  }),

  listCardLinkTargets: appBackedRead("cards:getCardLinkTargets", {
    input: (call) => ({ cardIds: call.query.getAll("id") }),
    output: (items) => v1Json(200, { items }),
  }),

  getCardFileUrl: appBackedRead("cards:getFileDownloadUrl", {
    input: (call) => ({ cardId: call.params.cardId }),
    output: (url) => v1Json(200, { url }),
  }),

  getCardSimilarSummary: appBackedRead("cards:similarAnchorSummary", {
    input: (call) => ({ cardId: call.params.cardId }),
  }),

  listCardBacklinks: appBackedRead("cards:getCardBacklinks", {
    input: (call) => ({ cardId: call.params.cardId }),
    output: (result) => {
      const { backlinks, hasMore } = result as {
        backlinks: unknown[];
        hasMore: boolean;
      };
      return v1Json(200, { items: backlinks, hasMore });
    },
  }),

  getCardLinkCheck: appBackedRead("card/linkCheck:getLinkCheck", {
    input: (call) => ({ cardId: call.params.cardId }),
    output: (check) => v1Json(200, { check }),
  }),

  getLatestImport: appBackedRead("dataImport:getLatestImport", {
    output: (latest) => v1Json(200, { import: latest }),
  }),

  listImportFailures: appBackedRead("dataImport:getImportFailureSamples", {
    input: (call) => ({ jobId: call.params.importId }),
    output: (items) => v1Json(200, { items }),
  }),

  getLinkPaste: appBackedRead("card/pasteLinks:getLinkPaste", {
    input: (call) => ({ jobId: call.params.pasteId }),
    output: (paste) =>
      paste === null ? notFound("Link paste not found") : v1Json(200, paste),
  }),
};
