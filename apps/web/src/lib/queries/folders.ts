import type { V1Result } from "@teak/api/operations";
import { type SkipToken, skipToken } from "@/lib/appStore";
import { PAGE_FRESH_MS, v1Query, v1QueryOrNull } from "../appQueries";
import type { V1Refusal } from "../v1Errors";

const notFound = ({ code }: V1Refusal) => code === "NOT_FOUND";

/** Every folder from `GET /v1/folders`'s answer, for `select`. */
export const selectFolders = (answer: V1Result<"listFolders">) => answer.items;

/** Reads of folders and their rules. */
export const folderQueries = {
  /** Every folder; the cache holds `GET /v1/folders`'s answer (`items`). */
  list: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query("listFolders", input === skipToken ? skipToken : {}),
    staleTimeMs: PAGE_FRESH_MS,
    select: selectFolders,
  }),
  /** One folder, or `null` once it's gone. */
  folder: (input: { folderId: string } | SkipToken) => ({
    staleTimeMs: PAGE_FRESH_MS,
    ...v1QueryOrNull(
      "getFolder",
      input === skipToken ? skipToken : { params: input },
      notFound
    ),
  }),
  /** How many cards a smart folder's search would hold. */
  rulePreview: (input: { query: string } | SkipToken) =>
    v1Query(
      "previewFolderRule",
      input === skipToken ? skipToken : { query: { q: input.query } }
    ),
  /** One rule run, or `null` once it's gone. */
  ruleRun: (input: { folderId: string; runId: string } | SkipToken) =>
    v1QueryOrNull(
      "getFolderRuleRun",
      input === skipToken ? skipToken : { params: input },
      notFound
    ),
};
