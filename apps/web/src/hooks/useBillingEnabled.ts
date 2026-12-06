import { useQuery } from "@tanstack/react-query";
import { accountQueries } from "@/lib/queries/account";

/**
 * Whether this deployment sells plans. A self-hosted deployment with
 * BILLING_DISABLED gives everyone Pro, so Plan and its Billing buttons have
 * nothing to show. True while loading, so Teak's own app never flickers.
 */
export const useBillingEnabled = (): boolean =>
  useQuery(accountQueries.billing()).data?.enabled ?? true;
