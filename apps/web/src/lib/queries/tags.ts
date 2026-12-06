import { api } from "@teak/shared/appApi";
import { queryFactory } from "../appQueries";

/** Reads of tags and the jobs that rename, merge or delete them. */
export const tagQueries = {
  summary: queryFactory(api.tags.listTagSummary),
  latestOperation: queryFactory(api.tags.getLatestTagOperation),
  operation: queryFactory(api.tags.getTagOperation),
};
