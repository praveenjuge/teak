import { z } from "zod";

// What Teak's apps send and get back organizing cards beyond the public
// folder and tag operations: a smart folder's preview, a card's folders, and
// the tag summary. All are `access: "session"`.

export const RulePreview = z.union([
  z.object({
    matches: z.number().int(),
    capped: z.boolean().describe("More cards match than were counted"),
  }),
  z.object({ error: z.string() }),
]);

export const SetCardFoldersRequest = z.strictObject({
  folderIds: z.array(z.string()),
});

export const CardFolders = z.object({ folderIds: z.array(z.string()) });

export const TagSummary = z.object({
  summary: z
    .object({
      items: z.array(
        z.object({
          name: z.string(),
          count: z.number().int(),
          label: z
            .string()
            .optional()
            .describe(
              "How the tag was last typed, when that differs from `name`"
            ),
        })
      ),
      isComplete: z.boolean(),
      computedAt: z.number(),
      isRefreshing: z.boolean(),
    })
    .nullable()
    .describe("null until Teak has counted the tags once"),
});
