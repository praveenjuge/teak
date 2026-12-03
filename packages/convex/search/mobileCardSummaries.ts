import { v } from "convex/values";
import { query } from "../_generated/server";
import {
  attachCardSummaryUrls,
  type CardWithUrls,
  linkPreviewImageFields,
} from "../card/queryUtils";
import { cardTypeValidator } from "../schema/validators/cards";
import { cardDisplayTitle, cardPreviewText } from "../shared/cardTitle";
import {
  searchCardsPaginatedArgsValidator,
  searchCardsPaginatedHandler,
} from "./searchCardsPaginated";

const mobileCardSummaryValidator = v.object({
  _creationTime: v.number(),
  _id: v.id("cards"),
  aspectRatio: v.optional(v.number()),
  colors: v.optional(v.array(v.string())),
  compactUrl: v.optional(v.string()),
  completedAt: v.optional(v.number()),
  fileName: v.optional(v.string()),
  isArchived: v.optional(v.boolean()),
  isFavorited: v.optional(v.boolean()),
  // A stage is still pending or running, so its title and pictures can still
  // change: an app not pushed updates reads the list again until it settles.
  isProcessing: v.optional(v.boolean()),
  linkCategory: v.optional(v.string()),
  linkPrice: v.optional(
    v.object({ amount: v.number(), currency: v.optional(v.string()) })
  ),
  ...linkPreviewImageFields,
  placeholderUrl: v.optional(v.string()),
  previewText: v.optional(v.string()),
  screenshotUrl: v.optional(v.string()),
  thumbnailUrl: v.optional(v.string()),
  title: v.string(),
  type: cardTypeValidator,
  url: v.optional(v.string()),
});

const paginationResultValidator = v.object({
  continueCursor: v.union(v.string(), v.null()),
  isDone: v.boolean(),
  page: v.array(mobileCardSummaryValidator),
  pageStatus: v.optional(
    v.union(v.literal("SplitRecommended"), v.literal("SplitRequired"), v.null())
  ),
  splitCursor: v.optional(v.union(v.string(), v.null())),
});

const ratio = (width?: number, height?: number) =>
  width && height && width > 0 && height > 0 ? width / height : undefined;

const mediaAspectRatio = (card: CardWithUrls) => {
  if (card.type === "link") {
    const override = card.hasThumbnailOverride
      ? card.thumbnailOverride
      : undefined;
    if (override) {
      return ratio(override.width, override.height);
    }
    const preview = card.metadata?.linkPreview;
    return card.linkPreviewImageUrl
      ? ratio(preview?.imageWidth, preview?.imageHeight)
      : ratio(preview?.screenshotWidth, preview?.screenshotHeight);
  }
  return ratio(card.fileMetadata?.width, card.fileMetadata?.height);
};

const RUNNING_STAGES = new Set(["pending", "in_progress"]);

const isProcessing = (card: CardWithUrls) =>
  Object.values(card.processingStatus ?? {}).some(
    (stage) =>
      stage !== undefined &&
      typeof stage === "object" &&
      "status" in stage &&
      RUNNING_STAGES.has(String(stage.status))
  );

export const toMobileCardSummary = (card: CardWithUrls) => {
  const fileName = card.fileMetadata?.fileName;
  const previewText = cardPreviewText(card);
  const title = cardDisplayTitle(card, previewText);
  const linkCategory = card.metadata?.linkCategory;

  return {
    _creationTime: card._creationTime,
    _id: card._id,
    aspectRatio: mediaAspectRatio(card),
    colors: card.colors?.map((color) => color.hex),
    compactUrl: card.compactUrl,
    completedAt: card.completedAt,
    fileName,
    hasThumbnailOverride: card.hasThumbnailOverride,
    isArchived: card.isArchived || undefined,
    isFavorited: card.isFavorited || undefined,
    isProcessing: isProcessing(card) || undefined,
    linkCategory: linkCategory?.category,
    linkPrice: linkCategory?.price,
    linkPreviewImageUrl: card.linkPreviewImageUrl,
    placeholderUrl: card.placeholderUrl,
    previewText,
    screenshotUrl: card.screenshotUrl,
    thumbnailUrl: card.thumbnailUrl,
    title,
    type: card.type,
    url: card.url,
  };
};

export const searchMobileCardSummariesPaginated = query({
  args: searchCardsPaginatedArgsValidator.fields,
  returns: paginationResultValidator,
  handler: async (ctx, args) => {
    const result = await searchCardsPaginatedHandler(ctx, args, {
      attach: attachCardSummaryUrls,
    });

    return {
      ...result,
      page: result.page.map(toMobileCardSummary),
    };
  },
});
