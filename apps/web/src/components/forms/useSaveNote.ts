import { useAtomValue } from "@effect/atom-react";
import { useAppFire } from "@/lib/appStore/useAppEffects";
import { type OpenCard, saveSearchAsNote, savingSearchAtom } from "./saveNote";

/** `save` is undefined when a search has no words to save as a note. */
export function useSaveSearchAsNote({
  noteText,
  onOpenCard,
}: {
  noteText: string | null;
  onOpenCard?: OpenCard;
}) {
  const fire = useAppFire();
  const saving = useAtomValue(savingSearchAtom);
  const save = noteText
    ? () => fire(saveSearchAsNote(noteText, onOpenCard))
    : undefined;
  return { save, saving };
}
