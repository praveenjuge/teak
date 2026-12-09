import { z } from "zod";
import { FOLDER_COLORS, MAX_FOLDERS_PER_CARD } from "../folders";
import {
  HIGHLIGHT_SOURCES,
  MAX_HIGHLIGHT_NOTE_CHARS,
  MAX_HIGHLIGHT_QUOTE_CHARS,
} from "../highlights/constants";
import { TAG_OPERATION_COUNT_LIMIT } from "../tags";

// Tags, folders, highlights and exports as the public API answers them, and
// the highlight bodies the Core Worker parses by hand. The OpenAPI document
// is written from these (`publicApiOpenApi`).

export const TagOperation = z
  .object({
    id: z.string(),
    kind: z.enum(["rename", "merge", "delete"]),
    from: z.string().describe("The tag being changed, lowercased."),
    to: z
      .string()
      .nullable()
      .describe("The new name (rename) or the tag merged into (merge)."),
    status: z.enum(["running", "completed", "failed"]),
    total: z
      .number()
      .describe(
        `Cards carrying the tag when the change started (counted up to ${TAG_OPERATION_COUNT_LIMIT}).`
      ),
    processed: z.number().describe("Cards looked at so far."),
    changed: z.number().describe("Cards rewritten so far."),
    error: z.string().nullable(),
    createdAt: z.number(),
    updatedAt: z.number(),
    completedAt: z.number().nullable(),
  })
  .describe(
    "A library-wide tag change. It rewrites user and AI tags on every card, including cards in Trash and Archive, matching the tag ignoring case."
  );

export const TagOperationStarted = z.intersection(
  TagOperation,
  z.object({
    operationId: z
      .string()
      .describe("Poll GET /v1/tags/operations/{operationId}."),
  })
);

export const LatestTagOperation = z.object({
  operation: TagOperation.nullable().describe(
    "null before the first tag change"
  ),
});

export const TagCount = z.object({ count: z.number(), name: z.string() });

export const TagsResponse = z.object({
  isComplete: z
    .boolean()
    .describe(
      "False when a very large library reached the listing's read limit and some tags or counts are missing."
    ),
  items: z
    .array(TagCount)
    .describe(
      "Lowercase tag names on cards outside Trash and Archive, including tags Teak added, with the number of cards that have each. Any name works as the `tag` filter on GET /v1/cards."
    ),
});

export const Highlight = z
  .object({
    id: z.string(),
    cardId: z.string(),
    quote: z.string().describe("The highlighted text."),
    note: z.string().nullable(),
    anchored: z
      .boolean()
      .describe(
        "False while Teak hasn't found the quote in the card's saved article: an imported highlight waiting for the article, or one the article doesn't have."
      ),
    source: z
      .enum(HIGHLIGHT_SOURCES)
      .describe(
        "Where it was made: in Teak's reader, through this API, or by an import. Clients should accept values they don't know."
      ),
    createdAt: z.number(),
    updatedAt: z.number(),
    articleKey: z
      .string()
      .nullable()
      .describe(
        "The saved article `start` and `end` count in; null until the highlight is anchored. A highlight made with offsets sends it back."
      ),
    start: z
      .number()
      .int()
      .nullable()
      .describe(
        "Where the quote starts in the article's reader text, in UTF-16 code units; null while unanchored."
      ),
    end: z
      .number()
      .int()
      .nullable()
      .describe("Where the quote ends (exclusive); null while unanchored."),
    prefix: z
      .string()
      .nullable()
      .describe(
        "A few characters just before the quote, to find it again in a changed article."
      ),
    suffix: z
      .string()
      .nullable()
      .describe("A few characters just after the quote."),
  })
  .describe(
    "A passage highlighted in a link's article, with an optional note."
  );

export const HighlightCreated = z.intersection(
  Highlight,
  z.object({
    merged: z
      .boolean()
      .describe(
        "True when the passage overlapped highlights and merged with them into this one."
      ),
  })
);

export const HighlightList = z.object({ items: z.array(Highlight) });

export const HighlightCreateRequest = z.object({
  quote: z
    .string()
    .describe(
      `Text from the card's article, at most ${MAX_HIGHLIGHT_QUOTE_CHARS.toLocaleString("en")} characters. Whitespace, curly quotes, dash styles and case don't need to match.`
    ),
  note: z
    .string()
    .describe(
      `At most ${MAX_HIGHLIGHT_NOTE_CHARS.toLocaleString("en")} characters.`
    )
    .optional(),
  prefix: z
    .string()
    .describe(
      "Text just before the quote, to pick one of its repeats. Without it, or `suffix`, the first match is highlighted."
    )
    .optional(),
  suffix: z
    .string()
    .describe("Text just after the quote, to pick one of its repeats.")
    .optional(),
  articleKey: z
    .string()
    .describe(
      "With `start` and `end`: the saved article the offsets count in, as an anchored highlight's `articleKey` names it. Send all three to highlight exactly that span instead of searching for the quote; a card whose article changed since answers CONFLICT."
    )
    .optional(),
  start: z
    .number()
    .int()
    .min(0)
    .describe(
      "Where the quote starts in the article's reader text, in UTF-16 code units. `end - start` must be the quote's length."
    )
    .optional(),
  end: z
    .number()
    .int()
    .describe("Where the quote ends (exclusive).")
    .optional(),
});

export const HighlightUpdateRequest = z.object({
  note: z
    .string()
    .nullable()
    .describe(
      `The new note, at most ${MAX_HIGHLIGHT_NOTE_CHARS.toLocaleString("en")} characters, or null to clear it.`
    ),
});

export const FolderRules = z.object({
  autoTags: z
    .array(z.string())
    .describe(
      "Tags every card that joins the folder gets, however it joins. They stay when the card leaves."
    ),
  autoFile: z
    .object({ query: z.string(), enabled: z.boolean() })
    .nullable()
    .describe(
      "A search that files matching cards into the folder once their AI tags are written; null when the folder has none."
    ),
});

export const Folder = z.object({
  id: z.string(),
  name: z.string(),
  color: z.enum(FOLDER_COLORS).nullable(),
  kind: z
    .enum(["manual", "smart"])
    .describe(
      "`manual` folders hold the cards put in them; `smart` folders show the cards that match their `query` when listed."
    ),
  query: z
    .string()
    .nullable()
    .describe(
      "A smart folder's search (the same grammar as `q`), written the canonical way; null for a manual folder."
    ),
  cardCount: z
    .number()
    .nullable()
    .describe(
      "Cards in a manual folder that are not archived or in Trash; null for a smart folder, whose cards are found when listed."
    ),
  rules: FolderRules.nullable().describe(
    "A manual folder's rules; null for a smart folder."
  ),
  ruleRunId: z
    .string()
    .nullable()
    .describe(
      "The folder's latest rule run, which saving its rules starts. Follow it with getFolderRuleRun."
    ),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const FolderList = z.object({ items: z.array(Folder) });

export const FolderRuleRun = z
  .object({
    id: z.string(),
    folderId: z.string(),
    status: z.enum(["running", "done", "undoing", "undone", "superseded"]),
    filedCount: z.number().describe("Cards the run filed into the folder."),
    taggedCount: z.number().describe("Cards the run added tags to."),
    changedCount: z
      .number()
      .describe(
        "Cards the run filed or tagged, each counted once: what undoing it takes back."
      ),
    canUndo: z.boolean(),
    createdAt: z.number(),
    completedAt: z.number().nullable(),
  })
  .describe(
    "A pass of a folder's rules over the cards already in the library. It can be undone for 24 hours."
  );

export const FolderCardsResult = z.object({
  updatedIds: z.array(z.string()),
  failedIds: z
    .array(z.string())
    .describe(
      "Cards left unchanged: missing, another account's, or (when adding) already in the most folders a card can be in."
    ),
  folderLimitIds: z
    .array(z.string())
    .describe(
      `Failed cards that are already in ${MAX_FOLDERS_PER_CARD} folders.`
    ),
});

export const ExportJob = z.object({
  id: z.string(),
  status: z.enum([
    "pending",
    "running",
    "ready",
    "failed",
    "canceled",
    "expired",
  ]),
  stage: z.enum(["snapshotting", "archiving"]).nullable().optional(),
  processedCount: z.number().nullable().optional(),
  cardCount: z.number().nullable().optional(),
  filesIncluded: z.number().nullable().optional(),
  filesOmitted: z.number().nullable().optional(),
  sizeBytes: z.number().nullable().optional(),
  failureClass: z.string().nullable().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  completedAt: z.number().nullable().optional(),
  expiresAt: z.number().nullable().optional(),
  downloadUrl: z
    .string()
    .nullable()
    .describe(
      "Short-lived signed URL for the ZIP, present while the export is ready and not expired."
    ),
});

export const ExportStarted = z.object({ job: ExportJob });

export const LatestExport = z.object({
  job: ExportJob.nullable(),
  canStartNew: z.boolean(),
  nextAvailableAt: z
    .number()
    .nullable()
    .describe("When the next export can start, or null if one can start now"),
});
