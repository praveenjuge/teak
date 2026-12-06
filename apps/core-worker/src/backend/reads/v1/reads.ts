import { ACCOUNT_V1_READS } from "../account/v1";
import { LIBRARY_V1_READS } from "../library/v1";
import { CARD_HELPER_V1_READS } from "./cardHelpers";
import { CARD_LIBRARY_V1_READS } from "./cardLibrary";
import { CARD_V1_READS } from "./cards";
import type { V1Reads } from "./envelope";

// Every `/v1` GET the backend serves, by operation ID, from each domain.
export const V1_READS: V1Reads = {
  ...CARD_V1_READS,
  ...LIBRARY_V1_READS,
  ...ACCOUNT_V1_READS,
  ...CARD_HELPER_V1_READS,
  ...CARD_LIBRARY_V1_READS,
};
