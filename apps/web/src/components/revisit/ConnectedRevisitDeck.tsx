import type { Effect } from "effect";
import { useCallback } from "react";
import { useRevisitDeck } from "../../hooks/useRevisitDeck";
import type { CardsSearchQueryArgs } from "../../lib/cardsSearchState";
import { RevisitDeck } from "./RevisitDeck";

export interface ConnectedRevisitDeckProps {
  onArchive: (cardId: string) => Effect.Effect<boolean>;
  onExit: () => void;
  onOpenCard: (cardId: string) => void;
  onStartOver: () => void;
  onUnarchive: (cardId: string) => Effect.Effect<boolean>;
  /** Always true: the screen renders the deck only while revisiting. */
  open: boolean;
  queryArgs: CardsSearchQueryArgs | null;
}

export function ConnectedRevisitDeck({
  onArchive,
  onExit,
  onOpenCard,
  onStartOver,
  onUnarchive,
  queryArgs,
}: ConnectedRevisitDeckProps) {
  const deck = useRevisitDeck({ onArchive, onUnarchive, queryArgs });
  const { finish } = deck;
  const exit = useCallback(() => {
    finish();
    onExit();
  }, [finish, onExit]);
  return (
    <RevisitDeck
      deck={deck}
      onExit={exit}
      onOpenCard={onOpenCard}
      onStartOver={onStartOver}
      open
    />
  );
}
