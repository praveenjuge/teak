import type { Effect } from "effect";
import * as Component from "effect/ui/Component";
import { useState } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { useStableHandlers } from "../../hooks/useStableHandlers";
import type { CardsSearchQueryArgs } from "../../lib/cardsSearchState";
import { ChangeArchived, RevisitDeck } from "./RevisitDeck";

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

/** The deck with the library screen's own archive action and its toasts. */
export function ConnectedRevisitDeck({
  onArchive,
  onExit,
  onOpenCard,
  onStartOver,
  onUnarchive,
  queryArgs,
}: ConnectedRevisitDeckProps) {
  const { change } = useStableHandlers({
    change: (cardId: string, archived: boolean) =>
      archived ? onArchive(cardId) : onUnarchive(cardId),
  });
  const [Deck] = useState(() =>
    RevisitDeck.pipe(Component.provide(ChangeArchived.layerOf(change)))
  );
  return (
    <EffectView
      component={Deck}
      onEmit={(event) => {
        if (event._tag === "OpenCard") {
          onOpenCard(event.cardId);
        } else if (event._tag === "StartOver") {
          onStartOver();
        } else {
          onExit();
        }
      }}
      props={{ query: queryArgs ? JSON.stringify(queryArgs) : null }}
    />
  );
}
