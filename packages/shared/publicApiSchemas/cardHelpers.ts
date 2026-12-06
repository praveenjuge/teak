import { z } from "zod";
import { cardTypes } from "../constants";
import { SEARCH_MODES } from "../publicApiContract";
import { CARD_LIST_SORTS } from "../search/sort";

// What the card helpers Teak's apps call take and answer: a new vault's
// setup, Trash, top sites, card links, media links, link checks and pasting many links. All
// are `access: "session"`.

const cardType = z.enum(cardTypes);

export const VaultSetup = z.object({
  status: z
    .enum(["running", "ready"])
    .describe("`running` while a new account's sample cards are added"),
  startedAt: z
    .number()
    .nullable()
    .describe("When the setup started (Unix ms); null once it's ready"),
});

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

export const RefreshMediaUrlRequest = z
  .strictObject({
    key: z.string().optional().describe("The storage key of the file"),
    url: z
      .string()
      .optional()
      .describe(
        "Instead of `key`: the card's link that stopped working, such as an expired `thumbnailUrl`. An image link's size is kept unless `rendition` says otherwise."
      ),
    rendition: z.enum(["tiny", "compact", "grid", "detail"]).optional(),
  })
  .refine((body) => Boolean(body.key) !== Boolean(body.url), {
    message: "Send `key` or `url`",
  });

/**
 * What the library grid shows: its search box, filters and view. The grid
 * reads pages of these (`listLibraryCards`) and asks Teak to look them up by
 * meaning (`requestLibraryMeaning`) or score the best matches
 * (`requestLibraryRelevance`) while the words match at once.
 */
export const LibrarySearch = z.strictObject({
  q: z
    .string()
    .optional()
    .describe(
      "The search box: words, `#tags`, qualifiers like `is:pinned`, and the commands Teak's search box understands"
    ),
  type: z
    .array(cardType)
    .optional()
    .describe("Card types to match; any of them"),
  favorited: z.boolean().optional().describe("Only favorites when true"),
  trashed: z.boolean().optional().describe("Only cards in Trash when true"),
  archived: z
    .enum(["exclude", "only"])
    .optional()
    .describe("Archived cards: left out (default) or only them"),
  style: z.array(z.string()).optional().describe("Visual styles; any of them"),
  hue: z.array(z.string()).optional().describe("Color hues; any of them"),
  hex: z.array(z.string()).optional().describe("Colors by hex; any of them"),
  savedFrom: z
    .number()
    .optional()
    .describe("With `savedTo`: only cards saved at or after this (Unix ms)"),
  savedTo: z
    .number()
    .optional()
    .describe("With `savedFrom`: only cards saved before this (Unix ms)"),
  sort: z.enum(CARD_LIST_SORTS).optional().describe("As `listCards` sorts"),
  shuffleSeed: z
    .number()
    .int()
    .optional()
    .describe("With `sort=shuffle`: the order to shuffle in"),
  folder: z.string().optional().describe("A folder ID: only its cards"),
  folderQuery: z
    .string()
    .optional()
    .describe(
      "With a smart `folder`: the folder's search as the grid has it, combined with `q`"
    ),
  tag: z.string().optional().describe("Only cards with this tag"),
  mode: z
    .enum(SEARCH_MODES)
    .optional()
    .describe("How `q` finds cards, as on `listCards`"),
  excludePinned: z
    .boolean()
    .optional()
    .describe("Leave out pinned cards, which the grid shows above itself"),
});

export const LibraryMeaningRequest = z.strictObject({
  q: z.string().describe("The search box"),
  folder: z.string().optional().describe("A folder ID"),
  folderQuery: z.string().optional().describe("A smart folder's search"),
});

export const LibrarySearchOutcome = z.object({
  outcome: z
    .enum([
      "ok",
      "skipped",
      "pending",
      "rate_limited",
      "unavailable",
      "anchor_unavailable",
    ])
    .describe(
      "`ok` when the results are ready for the next read of `listLibraryCards`; `skipped` when there was nothing to look up"
    ),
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

const linkOutcome = z
  .enum(["alive", "dead", "unsure", "cached_alive", "cached_dead"])
  .describe("What the check found; `cached_` ones reused a recent check");

const checkReason = z
  .string()
  .optional()
  .describe("A short code for why the link looked dead or unsure");

export const LinkOpenTarget = z.discriminatedUnion("target", [
  z.object({ target: z.literal("unavailable") }),
  z.object({
    target: z.literal("original"),
    url: z.string(),
    outcome: linkOutcome.optional(),
    reason: checkReason,
  }),
  z.object({
    target: z.literal("archive"),
    url: z.string().describe("The original link"),
    archiveUrl: z
      .string()
      .optional()
      .describe("The saved copy, when the archive has a page to open"),
    capturedAt: z.number().describe("When the copy was saved (Unix ms)"),
    kind: z.enum(["full", "text_only"]),
    outcome: linkOutcome,
    reason: checkReason,
    sourceHost: z.string().optional(),
  }),
]);

export const StartLinkPasteRequest = z.strictObject({
  urls: z.array(z.string()),
});

export const LinkPasteStarted = z.object({ id: z.string() });

export const LinkPaste = z.object({
  status: z.enum(["running", "done", "failed", "stopped_at_limit"]),
  total: z.number().int(),
  processed: z.number().int(),
  created: z.number().int(),
  resaved: z.number().int(),
  failed: z.number().int(),
  omittedOverLimit: z
    .number()
    .int()
    .describe("Links left out past the most one paste takes"),
  omittedRepeats: z
    .number()
    .int()
    .describe("Links left out because the paste had them already"),
});
