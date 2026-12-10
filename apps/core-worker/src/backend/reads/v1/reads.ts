import { ACCOUNT_V1_READS } from "../../account/v1Reads";
import { CARD_LIBRARY_V1_READS } from "../../cards/v1/cardLibrary";
import { CARD_HELPER_V1_READS } from "../../cards/v1/helperReads";
import { CARD_V1_READS } from "../../cards/v1/reads";
import { FOLDER_V1_READS } from "../../folders/v1Reads";
import { HIGHLIGHT_V1_READS } from "../../highlights/v1Reads";
import { TAG_V1_READS } from "../../tags/v1Reads";
import type { V1Reads } from "./envelope";

// Every `/v1` GET the backend serves, by operation ID, from each domain.
export const V1_READS: V1Reads = {
  ...CARD_V1_READS,
  ...TAG_V1_READS,
  ...FOLDER_V1_READS,
  ...HIGHLIGHT_V1_READS,
  ...ACCOUNT_V1_READS,
  ...CARD_HELPER_V1_READS,
  ...CARD_LIBRARY_V1_READS,
};
