import { opensOnRead } from "@teak/shared/article";
import { Effect } from "effect";
import { useState } from "react";
import { articleReaderState } from "@/components/card-previews/articleReaderState";
import type { ClientCard } from "@/lib/cardTypes";
import { useScoped } from "@/lib/scoped";
import type { StageView } from "./CardStage";

/** Whether the open card shows as a preview or to read. */
export const useStageView = (
  card: ClientCard | null | undefined,
  open: boolean
) => {
  const [choice, setChoice] = useState<{
    cardId: string;
    view: StageView;
  } | null>(null);
  const available = card ? articleReaderState(card).kind !== "none" : false;
  const fallback: StageView = opensOnRead(card?.linkCategory ?? undefined)
    ? "read"
    : "preview";
  let view: StageView = "preview";
  if (card && available) {
    view = choice?.cardId === card.id ? choice.view : fallback;
  }
  const cardId = card?.id;
  const setView = (next: StageView) => {
    if (cardId) {
      setChoice({ cardId, view: next });
    }
  };
  useScoped(
    () =>
      Effect.sync(() => {
        if (!open) {
          setChoice(null);
        }
      }),
    [open]
  );
  return {
    available,
    setView,
    toggle: () => setView(view === "read" ? "preview" : "read"),
    view,
  };
};
