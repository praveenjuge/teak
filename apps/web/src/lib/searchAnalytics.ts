import {
  parseSearchQuery,
  searchExpressionQualifiers,
  searchOperatorsUsed,
} from "@teak/shared";
import { captureEvent } from "@teak/shared/telemetry/analytics";

/** Reports a finished search by the kinds of filter it used, never its words. */
export const reportSearch = (
  searchQuery: string,
  resultCount: number
): void => {
  const parsed = parseSearchQuery(searchQuery);
  const qualifiers = Array.from(
    new Set(
      [
        ...parsed.qualifiers,
        ...searchExpressionQualifiers(parsed.expression),
      ].map((qualifier) => qualifier.key)
    )
  );
  captureEvent("search_performed", {
    ...(qualifiers.length > 0 ? { qualifiers } : {}),
    result_count: resultCount,
    zero_result: resultCount === 0,
  });
  if (parsed.expression) {
    captureEvent("search_operator_used", searchOperatorsUsed(parsed));
  }
};
