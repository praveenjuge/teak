import { api } from "@teak/shared/appApi";
import { queryFactory } from "../appQueries";

/** Reads of the account's imports and exports. */
export const dataQueries = {
  latestImport: queryFactory(api.dataImport.getLatestImport),
  importFailures: queryFactory(api.dataImport.getImportFailureSamples),
  latestExport: queryFactory(api.dataExport.getLatestExport),
};
