import * as Atom from "effect/reactivity/Atom";
import * as UiAtom from "effect/ui/UiAtom";
import { isOptimisticCard } from "@/components/cards/types";
import { type PendingUpload, pendingUploads } from "./pendingUploads";

/**
 * A card's upload for an Effect UI component's `reads`, or null for a card
 * that isn't a file on its way up. Select the card's id.
 */
export const UploadReader = UiAtom.family(
  Atom.family((cardId: string) =>
    Atom.readable<PendingUpload | null>((get) => {
      if (!isOptimisticCard(cardId)) {
        return null;
      }
      const entry = () => pendingUploads.entry(cardId) ?? null;
      get.addFinalizer(pendingUploads.subscribe(() => get.setSelf(entry())));
      return entry();
    })
  ),
  { name: "UploadReader" }
);
