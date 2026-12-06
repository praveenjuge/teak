import { api } from "@teak/shared/appApi";
import { queryFactory } from "../appQueries";

/** Reads of folders and their rules. */
export const folderQueries = {
  list: queryFactory(api.folders.listFolders),
  folder: queryFactory(api.folders.getFolder),
  rulePreview: queryFactory(api.folders.previewFolderRule),
  ruleRun: queryFactory(api.folders.getFolderRuleRun),
};
