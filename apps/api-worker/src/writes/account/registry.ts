import { API_KEY_WRITES } from "./apiKeys";
import { BILLING_WRITES } from "./billing";
import type { AccountWrites } from "./context";
import { DELETION_WRITES } from "./deletion";
import { INBOUND_WRITES } from "./inbound";
import { WORKOS_WRITES } from "./workos";

// Every account write teak-api serves (src/writes/account/context.ts).
export const ACCOUNT_WRITES: AccountWrites = {
  ...API_KEY_WRITES,
  ...INBOUND_WRITES,
  ...BILLING_WRITES,
  ...WORKOS_WRITES,
  ...DELETION_WRITES,
};
