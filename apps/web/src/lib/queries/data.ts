import type { V1Result } from "@teak/api/operations";
import { type SkipToken, skipToken } from "@/lib/appStore";
import { PAGE_FRESH_MS, v1Query } from "../appQueries";

/** Reads of the account's imports and exports. */
export const dataQueries = {
  /** The latest import, or `null` before the first. */
  latestImport: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query("getLatestImport", input === skipToken ? skipToken : {}),
    staleTimeMs: PAGE_FRESH_MS,
    select: (answer: V1Result<"getLatestImport">) => answer.import,
  }),
  /** A few of a finished import's failed items. */
  importFailures: (input: { importId: string } | SkipToken) => ({
    ...v1Query(
      "listImportFailures",
      input === skipToken ? skipToken : { params: input }
    ),
    select: (answer: V1Result<"listImportFailures">) => answer.items,
  }),
  /** The latest export, and whether a new one can start. */
  latestExport: (input: Record<string, never> | SkipToken = {}) => ({
    staleTimeMs: PAGE_FRESH_MS,
    ...v1Query("getLatestExport", input === skipToken ? skipToken : {}),
  }),
};
