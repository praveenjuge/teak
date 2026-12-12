import {
  LINK_CATEGORY_DEFAULT_CONFIDENCE,
  type LinkCategoryMetadata,
} from "@teak/shared";
import {
  applyLinkCategoryDecision,
  type CategorizationContextCard,
  type CategoryClassificationResult,
  classifyLinkCategory,
  enrichLinkCategory,
  linkCategoryDecisionParams,
  normalizeUrlForComparison,
  parseStructuredData,
  projectCategorizationSnapshot,
  readLinkCategoryReply,
  remoteLookupInput,
  type StructuredDataResult,
} from "@teak/shared/linkCategory/rules";
import { Effect } from "effect";
import { call, StepFailed } from "../step";
import {
  type CardJob,
  cardWrites,
  fitsHeld,
  type HeldWrite,
  type LoadedCard,
  loadAndMark,
} from "./context";
import { runDecision } from "./decisions";
import {
  fetchLinkPageForCard,
  gunzipBase64,
  storeLinkPreviewImage,
} from "./linkMetadata";
import { archiveRawMetadata, hydrateArchivedMetadata } from "./rawMetadata";
import {
  type RemoteDetails,
  remoteDetails,
  remoteSourceFor,
} from "./remote/index";

const MAX_FETCH_BODY_SIZE = 250_000;
const METADATA_TTL_MS = 1000 * 60 * 60 * 24 * 30;

const fetchStructuredData = (job: CardJob, url: string) =>
  Effect.gen(function* () {
    const outcome = yield* fetchLinkPageForCard(job, url);
    if (outcome.kind !== "ok" || !outcome.data.fetched) {
      return null;
    }
    const { htmlGzipBase64 } = outcome.data;
    const html = yield* call(() => gunzipBase64(htmlGzipBase64));
    if (!html) {
      return null;
    }
    const parsed = parseStructuredData(
      html.length > MAX_FETCH_BODY_SIZE
        ? html.slice(0, MAX_FETCH_BODY_SIZE)
        : html
    );
    parsed.meta = { fetchedAt: Date.now() };
    return parsed as StructuredDataResult | null;
  }).pipe(
    // A page without readable structured data is just a page without it.
    Effect.catchCause(() => Effect.succeed(null))
  );

const reviewLinkCategoryWithClef = Effect.fn(function* (
  job: CardJob,
  card: CategorizationContextCard,
  classification: CategoryClassificationResult,
  sourceUrl: string,
  structuredEntities: unknown
) {
  const params = linkCategoryDecisionParams(
    card,
    classification,
    sourceUrl,
    structuredEntities
  );
  if (!params) {
    return classification;
  }
  const result = yield* runDecision(job, {
    op: "decide-link-category",
    params,
    read: readLinkCategoryReply,
    userId: job.origin.vault,
  });
  return applyLinkCategoryDecision(classification, result);
});

const MAX_ARXIV_WAIT_MS = 10_000;

/**
 * Waits for one of arXiv's API slots (one request every 3 seconds for the
 * whole deployment); false when the queue is full.
 */
const takeArxivSlot = (job: CardJob): Promise<boolean> =>
  Effect.runPromise(
    Effect.gen(function* (): Effect.fn.Return<boolean> {
      const slot = yield* Effect.promise(() =>
        job.deps.backend.cardProcessing().takeArxivSlot()
      );
      if (!slot || slot.retryAfter > MAX_ARXIV_WAIT_MS) {
        return false;
      }
      if (slot.retryAfter > 0) {
        yield* Effect.sleep(slot.retryAfter);
      }
      return true;
    })
  );

const lookUpSiteDetails = (
  job: CardJob,
  card: CategorizationContextCard,
  classification: CategoryClassificationResult,
  structuredData: StructuredDataResult | null
): Effect.Effect<RemoteDetails | null> => {
  const input = remoteLookupInput(card, classification, structuredData);
  if (!remoteSourceFor(input)) {
    return Effect.succeed(null);
  }
  return remoteDetails(input, {
    pinnedFetch: job.deps.pinnedFetch,
    resolveDns: job.deps.resolveDns,
    takeArxivSlot: () => takeArxivSlot(job),
  });
};

const storeSiteImage = Effect.fn(function* (
  job: CardJob,
  loaded: LoadedCard,
  metadata: LinkCategoryMetadata,
  remote: RemoteDetails | null
) {
  const preview = loaded.card.metadata?.linkPreview;
  if (
    !remote?.imageUrl ||
    metadata.imageUrl !== remote.imageUrl ||
    preview?.status !== "success" ||
    preview.imageStorageKey ||
    preview.imageUrl
  ) {
    return;
  }
  return (
    (yield* storeLinkPreviewImage(
      job,
      loaded,
      remote.imageUrl,
      metadata.sourceUrl
    )) ?? undefined
  );
});

export interface CategorizationResult {
  category: string;
  confidence: number;
  /** The category's write, for the next step to make (`hold`). */
  held?: HeldWrite[];
  mode: "categorized" | "missing";
}

/**
 * Categorizes the link, first making the writes the step before it held.
 * With `hold`, a category write that fits is returned for the next step.
 */
export const categorizeLink = Effect.fn("cardProcessing.categorizeLink")(
  function* (
    job: CardJob,
    options: { held?: readonly HeldWrite[]; hold?: boolean } = {}
  ) {
    const loaded = yield* loadAndMark(job, ["categorize"], options.held);
    if (!loaded) {
      return {
        category: "other",
        confidence: 0,
        mode: "missing",
      } satisfies CategorizationResult;
    }
    const { card } = loaded;
    if (card.type !== "link") {
      return yield* new StepFailed({
        message: `Card ${job.cardId} is not a link card (type: ${card.type})`,
      });
    }
    const refresh = job.refresh === true;

    const contextCard = projectCategorizationSnapshot(
      card as unknown as CategorizationContextCard
    );
    const linkPreview =
      contextCard.metadata?.linkPreview?.status === "success"
        ? contextCard.metadata.linkPreview
        : undefined;
    const rawSourceUrl =
      contextCard.url || linkPreview?.finalUrl || linkPreview?.url || "";
    const sourceUrl = normalizeUrlForComparison(rawSourceUrl) || rawSourceUrl;
    const existingMetadata = contextCard.metadata?.linkCategory ?? undefined;
    const metadataFresh =
      existingMetadata?.fetchedAt &&
      Date.now() - existingMetadata.fetchedAt < METADATA_TTL_MS;
    const cachedSourceUrl =
      normalizeUrlForComparison(existingMetadata?.sourceUrl) ||
      existingMetadata?.sourceUrl;

    const save = Effect.fn(function* (
      metadata: LinkCategoryMetadata,
      previewImage?: Effect.Success<ReturnType<typeof storeSiteImage>>
    ) {
      const write: HeldWrite = {
        args: {
          cardId: job.cardId,
          metadata: yield* archiveRawMetadata(
            job,
            { keyPrefix: loaded.keyPrefix, userId: job.origin.vault },
            "linkCategory",
            metadata
          ),
          ...(previewImage ? { previewImage } : {}),
        },
        kind: "categorization",
      };
      const held = options.hold === true && fitsHeld(write);
      if (!held) {
        yield* cardWrites(job).updateCategorization(write.args);
      }
      return {
        category: metadata.category,
        confidence: metadata.confidence ?? LINK_CATEGORY_DEFAULT_CONFIDENCE,
        ...(held ? { held: [write] } : {}),
        mode: "categorized" as const,
      } satisfies CategorizationResult;
    });

    if (
      !refresh &&
      existingMetadata?.category &&
      sourceUrl &&
      cachedSourceUrl &&
      sourceUrl === cachedSourceUrl &&
      metadataFresh
    ) {
      return yield* save(existingMetadata);
    }

    // Read back first: the page's own audio, in its archived scrape, counts.
    const hydratedCard = yield* hydrateArchivedMetadata(
      job.env,
      { keyPrefix: loaded.keyPrefix, userId: job.origin.vault },
      contextCard
    );
    const classification = classifyLinkCategory(hydratedCard, sourceUrl);
    if (!classification) {
      return yield* new StepFailed({
        message: `Failed to classify link category for card ${job.cardId}`,
      });
    }

    const structuredMeta = existingMetadata?.raw?.structuredMeta;
    const structuredFetchedAt =
      (typeof structuredMeta === "object" &&
      structuredMeta !== null &&
      "fetchedAt" in structuredMeta &&
      typeof structuredMeta.fetchedAt === "number"
        ? structuredMeta.fetchedAt
        : undefined) ?? existingMetadata?.rawStructuredFetchedAt;
    const structuredFresh =
      structuredFetchedAt && Date.now() - structuredFetchedAt < METADATA_TTL_MS;
    const shouldFetchStructured =
      !!sourceUrl &&
      (refresh ||
        !(
          (existingMetadata?.raw?.structured ??
            existingMetadata?.rawHasStructured) ||
          structuredFresh
        ));
    const structuredData = shouldFetchStructured
      ? yield* fetchStructuredData(job, sourceUrl)
      : null;

    const reviewedClassification = yield* reviewLinkCategoryWithClef(
      job,
      hydratedCard,
      classification,
      sourceUrl,
      structuredData?.entities
    );
    const remote = yield* lookUpSiteDetails(
      job,
      hydratedCard,
      reviewedClassification,
      structuredData
    );
    const metadata = enrichLinkCategory(hydratedCard, reviewedClassification, {
      remote,
      structuredData,
    });
    return yield* save(
      metadata,
      yield* storeSiteImage(job, loaded, metadata, remote)
    );
  }
);
