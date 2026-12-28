import { Effect } from "effect";
import { getVaultSetup } from "../../account/reads";
import {
  getImportFailureSamples,
  getLatestImport,
  getLinkCheck,
  getLinkPaste,
} from "../../jobs/reads";
import { appBackedRead, contractQuery } from "../../reads/v1/appBacked";
import { type V1Reads, v1Json } from "../../reads/v1/envelope";
import { isJobProcessing } from "../../reads/v1/isProcessing";
import {
  getCardBacklinks,
  getCardLinkTargets,
  searchCardLinkSuggestions,
} from "../../search/cardLinks";
import {
  getFileDownloadUrl,
  listTopSites,
  trashCount,
} from "../../search/reads";
import { similarAnchorSummary } from "../../search/similar";
import { viewHasHiddenCards } from "../reads";

const notFound = (error: string) => v1Json(404, { code: "NOT_FOUND", error });

const withIsProcessing = (job: unknown) => ({
  ...(job as object),
  isProcessing: isJobProcessing((job as { status: string }).status),
});

export const CARD_HELPER_V1_READS: V1Reads = {
  getVaultSetup: appBackedRead(getVaultSetup, {
    output: (setup) =>
      v1Json(
        200,
        setup === null
          ? { status: "ready", isProcessing: false, startedAt: null }
          : {
              status: "running",
              isProcessing: true,
              startedAt: (setup as { startedAt: number }).startedAt,
            }
      ),
  }),

  getTrashCount: appBackedRead(trashCount),

  listTopSites: appBackedRead(listTopSites, {
    input: (call) => contractQuery("listTopSites", call.query),
    output: (items) => v1Json(200, { items }),
  }),

  getHiddenCards: appBackedRead(viewHasHiddenCards, {
    input: Effect.fnUntraced(function* (call) {
      const { view, folder } = yield* contractQuery(
        "getHiddenCards",
        call.query
      );
      return {
        ...(view === undefined ? {} : { view }),
        ...(folder === undefined ? {} : { folderId: folder }),
      };
    }),
    output: (hidden) => v1Json(200, { hidden }),
  }),

  listCardLinkSuggestions: appBackedRead(searchCardLinkSuggestions, {
    input: (call) => ({
      query: call.query.get("q") ?? "",
      ...(call.query.has("exclude")
        ? { excludeCardId: call.query.get("exclude") }
        : {}),
    }),
    output: (items) => v1Json(200, { items }),
  }),

  listCardLinkTargets: appBackedRead(getCardLinkTargets, {
    input: (call) => ({ cardIds: call.query.getAll("id") }),
    output: (items) => v1Json(200, { items }),
  }),

  getCardFileUrl: appBackedRead(getFileDownloadUrl, {
    input: (call) => ({ cardId: call.params.cardId }),
    output: (url) => v1Json(200, { url }),
  }),

  getCardSimilarSummary: appBackedRead(similarAnchorSummary, {
    input: (call) => ({ cardId: call.params.cardId }),
    output: (summary) => v1Json(200, withIsProcessing(summary)),
  }),

  listCardBacklinks: appBackedRead(getCardBacklinks, {
    input: (call) => ({ cardId: call.params.cardId }),
    output: (result) => {
      const { backlinks, hasMore } = result as {
        backlinks: unknown[];
        hasMore: boolean;
      };
      return v1Json(200, { items: backlinks, hasMore });
    },
  }),

  getCardLinkCheck: appBackedRead(getLinkCheck, {
    input: (call) => ({ cardId: call.params.cardId }),
    output: (check) => v1Json(200, { check }),
  }),

  getLatestImport: appBackedRead(getLatestImport, {
    output: (latest) =>
      v1Json(200, { import: latest && withIsProcessing(latest) }),
  }),

  listImportFailures: appBackedRead(getImportFailureSamples, {
    input: (call) => ({ jobId: call.params.importId }),
    output: (items) => v1Json(200, { items }),
  }),

  getLinkPaste: appBackedRead(getLinkPaste, {
    input: (call) => ({ jobId: call.params.pasteId }),
    output: (paste) =>
      paste === null
        ? notFound("Link paste not found")
        : v1Json(200, withIsProcessing(paste)),
  }),
};
