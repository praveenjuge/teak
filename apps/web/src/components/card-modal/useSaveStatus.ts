import { Effect } from "effect";
import { useState } from "react";
import { after, useScoped } from "@/lib/scoped";
import type { CardSaveState } from "../../hooks/useCardModal";

export const SLOW_SAVE_MS = 1000;

export function useSaveStatus(
  saveState: CardSaveState
): Extract<CardSaveState, "saving" | "saved" | "error"> | null {
  const [isSlow, setIsSlow] = useState(false);

  useScoped(
    () =>
      Effect.sync(() => setIsSlow(false)).pipe(
        Effect.andThen(
          saveState === "saving"
            ? after(SLOW_SAVE_MS, () => setIsSlow(true))
            : Effect.void
        )
      ),
    [saveState]
  );

  if (saveState === "saving") {
    return isSlow ? "saving" : null;
  }
  if (saveState === "error" || saveState === "saved") {
    return saveState;
  }
  return null;
}
