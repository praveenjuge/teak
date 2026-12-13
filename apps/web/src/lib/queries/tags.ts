import type { V1Result } from "@teak/api/operations";
import { type SkipToken, skipToken } from "@/lib/appStore";
import { PAGE_FRESH_MS, v1Query, v1QueryOrNull } from "../appQueries";

export const tagQueries = {
  summary: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query("getTagSummary", input === skipToken ? skipToken : {}),
    staleTimeMs: PAGE_FRESH_MS,
    select: (answer: V1Result<"getTagSummary">) => answer.summary,
  }),
  latestOperation: (input: Record<string, never> | SkipToken = {}) => ({
    ...v1Query("getLatestTagOperation", input === skipToken ? skipToken : {}),
    select: (answer: V1Result<"getLatestTagOperation">) => answer.operation,
  }),
  operation: (input: { operationId: string } | SkipToken) =>
    v1QueryOrNull(
      "getTagOperation",
      input === skipToken ? skipToken : { params: input },
      ({ code }) => code === "NOT_FOUND"
    ),
};
