import { parseCardLinkIds } from "@teak/shared/cardLinks";
import { Effect } from "effect";
import { useCallback, useMemo, useRef } from "react";
import { runV1, v1 } from "@/lib/appApi";
import { skipToken, useQuery } from "@/lib/appStore";
import { cardQueries } from "@/lib/queries/cards";
import { useScoped } from "@/lib/scoped";
import type {
  CardLinkOptions,
  CardLinkTarget,
} from "../components/text-editor/types";

export function useCardLinkEditor({
  currentCardId,
  onOpenCard,
  value,
}: {
  currentCardId?: string;
  onOpenCard?: (cardId: string) => void;
  value: string;
}): CardLinkOptions {
  const idsKey = parseCardLinkIds(value).join(",");
  const cardIds = useMemo(() => (idsKey ? idsKey.split(",") : []), [idsKey]);
  const { data: found } = useQuery(
    cardQueries.linkTargets(cardIds.length > 0 ? { cardIds } : skipToken)
  );
  // While a changed id list loads, the last answer stands, so a missing
  // card's pill doesn't flash its stored title.
  const lastTargets = useRef<ReadonlyMap<string, CardLinkTarget>>(undefined);
  const targets = useMemo(() => {
    if (cardIds.length === 0) {
      return;
    }
    return Array.isArray(found)
      ? new Map<string, CardLinkTarget>(
          found.map((target: CardLinkTarget) => [target.id, target])
        )
      : lastTargets.current;
  }, [cardIds, found]);
  useScoped(
    () =>
      Effect.sync(() => {
        if (targets) {
          lastTargets.current = targets;
        }
      }),
    [targets]
  );
  const search = useCallback(
    (query: string) =>
      runV1(
        Effect.map(
          v1("listCardLinkSuggestions", {
            query: {
              q: query,
              ...(currentCardId ? { exclude: currentCardId } : {}),
            },
          }),
          (answer) => answer.items
        )
      ),
    [currentCardId]
  );
  return useMemo(
    () => ({ onOpenCard, search, targets }),
    [onOpenCard, search, targets]
  );
}
