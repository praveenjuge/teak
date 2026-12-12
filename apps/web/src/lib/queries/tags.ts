import type { V1Result } from "@teak/api/operations";
import { type SkipToken, skipToken } from "@/lib/appStore";
import { PAGE_FRESH_MS, v1Query, v1QueryOrNull } from "../appQueries";

/** Reads of tags and the jobs that rename, merge or delete them. */
export const tagQueries = {
  /** Every tag with its count, or `null` until Teak has counted them once. */
  summary: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query("getTagSummary", input === skipToken ? skipToken : {}),
    staleTimeMs: PAGE_FRESH_MS,
    select: (answer: V1Result<"getTagSummary">) => answer.summary,
  }),
  /** The latest tag change, or `null` before the first. */
  latestOperation: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query("getLatestTagOperation", input === skipToken ? skipToken : {}),
    select: (answer: V1Result<"getLatestTagOperation">) => answer.operation,
  }),
  /** One tag change, or `null` once it's gone. */
  operation: (input: { operationId: string } | SkipToken) =>
    v1QueryOrNull(
      "getTagOperation",
      input === skipToken ? skipToken : { params: input },
      ({ code }) => code === "NOT_FOUND"
    ),
};
