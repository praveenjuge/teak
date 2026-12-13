import { Effect } from "effect";
import { useMemo, useRef, useState } from "react";
import { useScoped } from "@/lib/scoped";
import { isOptimisticCard } from "../components/cards/types";
import { getAdjacentCardIdsKeepingPlace } from "../lib/cardNeighbors";
import type { ClientCard } from "../lib/cardTypes";
import { useStableHandlers } from "./useStableHandlers";

export function useCardStepping({
  cards,
  onSwitchCard,
  pinnedCards,
  selectedCardId,
}: {
  cards: readonly ClientCard[];
  onSwitchCard: (cardId: string) => void;
  pinnedCards: readonly ClientCard[];
  selectedCardId: string | null;
}) {
  const neighborIds = useMemo(
    () =>
      [...pinnedCards, ...cards]
        .map((card) => card.id as string)
        .filter((id) => !isOptimisticCard(id)),
    [cards, pinnedCards]
  );
  const [placeIds, setPlaceIds] = useState<readonly string[]>();
  if (
    selectedCardId &&
    placeIds !== neighborIds &&
    neighborIds.includes(selectedCardId)
  ) {
    setPlaceIds(neighborIds);
  }
  const { previous: previousCardId, next: nextCardId } = useMemo(
    () => getAdjacentCardIdsKeepingPlace(neighborIds, placeIds, selectedCardId),
    [neighborIds, placeIds, selectedCardId]
  );
  const steps = useMemo(
    () => ({ next: Boolean(nextCardId), previous: Boolean(previousCardId) }),
    [nextCardId, previousCardId]
  );
  const steppingToRef = useRef<string | null>(null);
  useScoped(
    () =>
      Effect.sync(() => {
        if (
          selectedCardId === null ||
          selectedCardId === steppingToRef.current
        ) {
          steppingToRef.current = null;
        }
      }),
    [selectedCardId]
  );

  const { onStep } = useStableHandlers({
    onStep: (direction: 1 | -1) => {
      const from = steppingToRef.current ?? selectedCardId;
      const { next, previous } = getAdjacentCardIdsKeepingPlace(
        neighborIds,
        placeIds,
        from
      );
      const target = direction > 0 ? next : previous;
      if (target) {
        steppingToRef.current = target;
        onSwitchCard(target);
      }
    },
  });

  return { onStep, steps };
}
