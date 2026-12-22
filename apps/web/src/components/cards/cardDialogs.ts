import { Effect } from "effect";
import * as Component from "effect/ui/Component";

/** The dialogs a card's own menu opens, each loaded when first asked for. */
export const LazyCardFolders = Component.lazy("CardFolders", () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("../folders/CardFolders")),
      (module) => module.CardFolders
    )
  )
);

export const LazyEditLink = Component.lazy("EditLink", () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("./EditLink")),
      (module) => module.EditLink
    )
  )
);

export const LazyConfirmation = Component.lazy("Confirmation", () =>
  Effect.runPromise(
    Effect.map(
      Effect.promise(() => import("@/components/ui/Confirmation")),
      (module) => module.Confirmation
    )
  )
);
