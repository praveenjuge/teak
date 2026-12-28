import { Effect } from "effect";
import * as Component from "effect/ui/Component";
import { loadPart } from "@/lib/loadPart";

/** The card dialog, whose code loads apart from the page. */
export const OpenCard = Component.lazy("OpenCard", () =>
  loadPart(
    () => import("./OpenCard"),
    (module) => module.OpenCard
  )
);

/** Loads it ahead, so the first card opens in one step, as later ones do. */
export const preloadOpenCard = Effect.ignore(
  Effect.tryPromise(() => OpenCard.preload())
);
