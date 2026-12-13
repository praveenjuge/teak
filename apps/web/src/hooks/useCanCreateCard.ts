import { useQuery } from "@/lib/appStore";
import { accountQueries } from "@/lib/queries/account";

export const useCanCreateCard = (): boolean | undefined =>
  useQuery(accountQueries.me()).data?.canCreateCard;
