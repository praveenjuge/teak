import * as Component from "effect/ui/Component";
import { loadPart } from "@/lib/loadPart";

/** The dialogs a card's own menu opens, each loaded when first asked for. */
export const LazyCardFolders = Component.lazy("CardFolders", () =>
  loadPart(
    () => import("../folders/CardFolders"),
    (module) => module.CardFolders
  )
);

export const LazyEditLink = Component.lazy("EditLink", () =>
  loadPart(
    () => import("./EditLink"),
    (module) => module.EditLink
  )
);

export const LazyConfirmation = Component.lazy("Confirmation", () =>
  loadPart(
    () => import("@/components/ui/Confirmation"),
    (module) => module.Confirmation
  )
);
