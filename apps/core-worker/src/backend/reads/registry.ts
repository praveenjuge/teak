import { ACCOUNT_READS } from "../account/reads";
import { CARD_READS } from "../cards/reads";
import { JOBS_READS } from "../jobs/reads";
import { SEARCH_READS } from "../search/reads";
import type { AppReads } from "./appApi";
import { LIBRARY_READS } from "./library/reads";

// Every app API read the backend serves, by function name. Each domain keeps
// its own: cards, search, library (folders, tags, highlights), account
// (sign-in, billing, settings, connections) and jobs (imports, exports,
// link checks, tag operations). An app function not here answers 501.
export const APP_READS: AppReads = {
  ...CARD_READS,
  ...SEARCH_READS,
  ...LIBRARY_READS,
  ...ACCOUNT_READS,
  ...JOBS_READS,
};
