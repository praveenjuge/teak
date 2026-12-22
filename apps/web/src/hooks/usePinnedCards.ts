import { skipToken, useQuery } from "@/lib/appStore";
import type { ClientCard } from "@/lib/cardTypes";
import { cardQueries } from "@/lib/queries/cards";

export function usePinnedCards(enabled = true): ClientCard[] | undefined {
  return useQuery(cardQueries.pinned(enabled ? {} : skipToken)).data;
}
