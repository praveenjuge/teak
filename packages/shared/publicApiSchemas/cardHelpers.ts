import { z } from "zod";
import { cardTypes } from "../constants";

// What the card helpers Teak's apps call take and answer: Trash, top
// sites, card links, media links, link checks and pasting many links. All
// are `access: "session"`.

const cardType = z.enum(cardTypes);

export const TrashCount = z.object({
  count: z.number().int(),
  more: z.boolean().describe("More trashed cards than one count reads"),
});

export const TopSites = z.object({
  items: z.array(
    z.object({ host: z.string(), label: z.string(), count: z.number().int() })
  ),
});

export const HiddenCards = z.object({
  hidden: z
    .boolean()
    .describe("Whether the empty view hides cards, such as archived ones"),
});

export const CardLinkSuggestions = z.object({
  items: z.array(
    z.object({ id: z.string(), title: z.string(), type: cardType })
  ),
});

export const CardLinkTargets = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      missing: z.boolean(),
      title: z.string().nullable(),
      type: cardType.nullable(),
    })
  ),
});

export const CardBacklinks = z.object({
  items: z.array(
    z.object({ id: z.string(), title: z.string().nullable(), type: cardType })
  ),
  hasMore: z.boolean(),
});

export const MediaUrl = z.object({ url: z.string().nullable() });

export const RefreshMediaUrlRequest = z.strictObject({
  key: z.string(),
  rendition: z.enum(["tiny", "compact", "grid", "detail"]).optional(),
});

export const SimilarSummary = z.object({
  status: z.enum(["ok", "pending", "unavailable"]),
  title: z.string().optional(),
});

export const UndoThumbnailRequest = z.strictObject({ changeId: z.string() });

export const UndoThumbnail = z.looseObject({
  status: z.enum(["restored", "expired"]),
});

export const LinkCheck = z.object({
  check: z
    .object({ checkedAt: z.number(), outcome: z.literal("dead") })
    .nullable(),
});

export const LinkOpenTarget = z.looseObject({
  target: z.enum(["original", "archive", "unavailable"]),
  url: z.string().optional(),
  archiveUrl: z.string().optional(),
});

export const StartLinkPasteRequest = z.strictObject({
  urls: z.array(z.string()),
});

export const LinkPasteStarted = z.object({ id: z.string() });

export const LinkPaste = z.looseObject({
  status: z.string(),
  total: z.number().int(),
  processed: z.number().int(),
  created: z.number().int(),
  resaved: z.number().int(),
  failed: z.number().int(),
});
