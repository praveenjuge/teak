import { useId } from "react";
import { useAppAuth } from "@/components/providers/AppDataProvider";
import { EffectView } from "@/components/ui/EffectView";
import { useStableHandlers } from "@/hooks/useStableHandlers";
import type { ClientCard } from "@/lib/cardTypes";
import { OpenCard, type OpenCardEvent } from "./OpenCard";

export interface ConnectedCardModalProps {
  card?: ClientCard | null;
  cardId: string | null;
  onCancel?: () => void;
  onCardTypeClick?: (cardType: string) => void;
  onInvalidCard?: () => void;
  onMoreLikeThis?: (cardId: string) => void;
  onOpenCard?: (cardId: string) => void;
  onStep?: (direction: 1 | -1) => void;
  onTagClick?: (tag: string) => void;
  open: boolean;
  openOrigin?: { x: number; y: number };
  steps?: { next: boolean; previous: boolean };
}

const NO_STEPS = { next: false, previous: false };

/** The open card's dialog, for the library screen. */
export function ConnectedCardModal({
  card = null,
  cardId,
  onCancel,
  onCardTypeClick,
  onInvalidCard,
  onMoreLikeThis,
  onOpenCard,
  onStep,
  onTagClick,
  open,
  openOrigin,
  steps = NO_STEPS,
}: ConnectedCardModalProps) {
  const id = useId();
  const { isAuthenticated, isLoading } = useAppAuth();
  const { openCard } = useStableHandlers({
    openCard: (opened: string) => onOpenCard?.(opened),
  });
  const onEmit = (event: OpenCardEvent) => {
    switch (event._tag) {
      case "Close":
        onCancel?.();
        break;
      case "FindSimilar":
        onMoreLikeThis?.(event.cardId);
        break;
      case "NoSuchCard":
        onInvalidCard?.();
        break;
      case "OpenCard":
        onOpenCard?.(event.cardId);
        break;
      case "PickTag":
        onTagClick?.(event.tag);
        break;
      case "PickType":
        onCardTypeClick?.(event.type);
        break;
      default:
        onStep?.(event.direction);
    }
  };
  return (
    <EffectView
      component={OpenCard}
      onEmit={onEmit}
      props={{
        canFindSimilar: onMoreLikeThis !== undefined,
        canPickType: onCardTypeClick !== undefined,
        card,
        cardId,
        id,
        onOpenCard: onOpenCard ? openCard : null,
        open,
        openOrigin,
        signedIn: isAuthenticated && !isLoading,
        steps: onStep ? steps : NO_STEPS,
      }}
    />
  );
}
