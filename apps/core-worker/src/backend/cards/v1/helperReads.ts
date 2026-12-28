import { Effect } from "effect";
import { getVaultSetup } from "../../account/reads";
import {
  getImportFailureSamples,
  getLatestImport,
  getLinkCheck,
  getLinkPaste,
} from "../../jobs/reads";
import { type V1Reads, v1Json } from "../../reads/v1/envelope";
import { isJobProcessing } from "../../reads/v1/isProcessing";
import { ok } from "../../reads/v1/shape";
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

const withIsProcessing = <Job extends { status: string }>(job: Job) => ({
  ...job,
  isProcessing: isJobProcessing(job.status),
});

export const CARD_HELPER_V1_READS: V1Reads = {
  getVaultSetup: (ctx) =>
    Effect.map(getVaultSetup(ctx), (setup) =>
      ok(
        setup === null
          ? { status: "ready", isProcessing: false, startedAt: null }
          : {
              status: "running",
              isProcessing: true,
              startedAt: setup.startedAt,
            }
      )
    ),

  getTrashCount: (ctx) => Effect.map(trashCount(ctx), ok),

  listTopSites: (ctx, { query }) =>
    Effect.map(listTopSites(ctx, query), (items) => ok({ items })),

  getHiddenCards: (ctx, { query }) =>
    Effect.map(
      viewHasHiddenCards(ctx, { folderId: query.folder, view: query.view }),
      (hidden) => ok({ hidden })
    ),

  listCardLinkSuggestions: (ctx, { query }) =>
    Effect.map(
      searchCardLinkSuggestions(ctx, {
        excludeCardId: query.exclude,
        query: query.q ?? "",
      }),
      (items) => ok({ items })
    ),

  listCardLinkTargets: (ctx, { query }) =>
    Effect.map(getCardLinkTargets(ctx, { cardIds: query.id ?? [] }), (items) =>
      ok({ items })
    ),

  getCardFileUrl: (ctx, { params }) =>
    Effect.map(getFileDownloadUrl(ctx, params), (url) => ok({ url })),

  getCardSimilarSummary: (ctx, { params }) =>
    Effect.map(similarAnchorSummary(ctx, params), (summary) =>
      ok(withIsProcessing(summary))
    ),

  listCardBacklinks: (ctx, { params }) =>
    Effect.map(getCardBacklinks(ctx, params), ({ backlinks, hasMore }) =>
      ok({ items: backlinks, hasMore })
    ),

  getCardLinkCheck: (ctx, { params }) =>
    Effect.map(getLinkCheck(ctx, params), (check) => ok({ check })),

  getLatestImport: (ctx) =>
    Effect.map(getLatestImport(ctx), (latest) =>
      ok({ import: latest && withIsProcessing(latest) })
    ),

  listImportFailures: (ctx, { params }) =>
    Effect.map(
      getImportFailureSamples(ctx, { jobId: params.importId }),
      (items) => ok({ items })
    ),

  getLinkPaste: (ctx, { params }) =>
    Effect.map(getLinkPaste(ctx, { jobId: params.pasteId }), (paste) =>
      paste === null
        ? notFound("Link paste not found")
        : ok(withIsProcessing(paste))
    ),
};
