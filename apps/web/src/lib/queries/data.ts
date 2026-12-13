import type { V1Result } from "@teak/api/operations";
import { type SkipToken, skipToken } from "@/lib/appStore";
import { PAGE_FRESH_MS, v1Query } from "../appQueries";

export const dataQueries = {
  latestImport: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query("getLatestImport", input === skipToken ? skipToken : {}),
    staleTimeMs: PAGE_FRESH_MS,
    select: (answer: V1Result<"getLatestImport">) => answer.import,
  }),
  importFailures: (input: { importId: string } | SkipToken) => ({
    ...v1Query(
      "listImportFailures",
      input === skipToken ? skipToken : { params: input }
    ),
    select: (answer: V1Result<"listImportFailures">) => answer.items,
  }),
  latestExport: (input: Record<string, never> | SkipToken = {}) => ({
    staleTimeMs: PAGE_FRESH_MS,
    ...v1Query("getLatestExport", input === skipToken ? skipToken : {}),
  }),
};
