import { shareQuery } from "@/lib/appStore/ui";
import { accountQueries } from "@/lib/queries/account";

/** The signed-in account, for the Settings pages that show it. */
export const Account = shareQuery("Account", accountQueries.me());
