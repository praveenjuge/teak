import { shareQuery } from "@/lib/appStore/ui";
import { accountQueries } from "@/lib/queries/account";

/** The signed-in account, for the Settings pages that show it. */
export const Account = shareQuery("Account", accountQueries.me());

/**
 * Whether plans are sold here, and the account's subscription. A self-hosted
 * Teak with BILLING_DISABLED gives everyone Pro, so Plan has nothing to show.
 * Pages show it while this loads, so Teak's own app never flickers.
 */
export const Billing = shareQuery("Billing", accountQueries.billing());
