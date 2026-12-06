import { useQuery } from "@tanstack/react-query";
import { accountQueries } from "@/lib/queries/account";

/**
 * Whether this account may make another card (the free card limit), or
 * `undefined` while that is loading. The one place the web app asks.
 */
export const useCanCreateCard = (): boolean | undefined =>
  useQuery(accountQueries.cardCreation()).data?.canCreateCard;
