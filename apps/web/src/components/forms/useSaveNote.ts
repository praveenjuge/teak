import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { useRef, useState } from "react";
import { useAppStore } from "@/lib/appStore";
import { StoreService } from "@/lib/appStore/ui";
import { fire } from "@/lib/scoped";
import { type OpenCard, saveNote } from "./saveNote";

/**
 * "Save as a note" for a search that found nothing: `save` is undefined
 * when there are no words to save. One save at a time, since offline or on
 * a slow connection the empty state stays until the server answers and each
 * click would save another copy.
 */
export function useSaveSearchAsNote({
  noteText,
  onOpenCard,
}: {
  noteText: string | null;
  onOpenCard?: OpenCard;
}) {
  const store = useAppStore();
  const [saving, setSaving] = useState(false);
  const inFlight = useRef<boolean>(false);
  const save = noteText
    ? () => {
        if (inFlight.current) {
          return;
        }
        inFlight.current = true;
        setSaving(true);
        fire(
          saveNote(noteText, { onOpenCard, via: "empty_search" }).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                inFlight.current = false;
                setSaving(false);
              })
            ),
            Effect.provideService(AtomRegistry.AtomRegistry, store.registry),
            Effect.provideService(StoreService, store)
          )
        );
      }
    : undefined;
  return { save, saving };
}
