import { PROCESSING_ACCOUNT_WRITES } from "../../../workflows/cardProcessing/vault/reprocess";
import { EXPORT_ACCOUNT_WRITES } from "../../../workflows/export/vault/app";
import { IMPORT_ACCOUNT_WRITES } from "../../../workflows/import/vault/app";
import { LINK_CHECK_WRITES } from "../../background/links/linkCheck";
import { UPLOAD_ACCOUNT_WRITES } from "../../background/uploads/registry";
import { SEARCH_ACTIONS } from "../search/actions";
import { API_KEY_WRITES } from "./apiKeys";
import { BILLING_WRITES } from "./billing";
import type { AccountWrites } from "./context";
import { DELETION_WRITES } from "./deletion";
import { INBOUND_WRITES } from "./inbound";
import { WORKOS_WRITES } from "./workos";

// Every account write the backend serves (src/writes/account/context.ts).
export const ACCOUNT_WRITES: AccountWrites = {
  ...API_KEY_WRITES,
  ...INBOUND_WRITES,
  ...BILLING_WRITES,
  ...WORKOS_WRITES,
  ...DELETION_WRITES,
  ...SEARCH_ACTIONS,
  ...PROCESSING_ACCOUNT_WRITES,
  ...EXPORT_ACCOUNT_WRITES,
  ...IMPORT_ACCOUNT_WRITES,
  ...LINK_CHECK_WRITES,
  ...UPLOAD_ACCOUNT_WRITES,
};
