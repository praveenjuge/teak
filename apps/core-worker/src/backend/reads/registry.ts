import { ACCOUNT_READS } from "../account/reads";
import { CARD_READS } from "../cards/reads";
import { FOLDER_READS } from "../folders/reads";
import { HIGHLIGHT_READS } from "../highlights/reads";
import { JOBS_READS } from "../jobs/reads";
import { SEARCH_READS } from "../search/reads";
import { TAG_READS } from "../tags/reads";
import type { AppReads } from "./appApi";

// Every app API read the backend serves, by function name. Each domain keeps
// its own: cards, search, folders, tags, highlights, account
// (sign-in, billing, settings, connections) and jobs (imports, exports,
// link checks, tag operations). An app function not here answers 501.
export const APP_READS: AppReads = {
  ...CARD_READS,
  ...SEARCH_READS,
  ...FOLDER_READS,
  ...TAG_READS,
  ...HIGHLIGHT_READS,
  ...ACCOUNT_READS,
  ...JOBS_READS,
};
