import { Effect } from "effect";
import { loadPart } from "@/lib/loadPart";

/** The card dialog's code, which loads apart from the page. */
export const openCardLoaded = () =>
  loadPart(
    () => import("./OpenCard"),
    (module) => module.OpenCard
  );

/** Loads it ahead of a card someone is about to open. */
export const preloadOpenCard = Effect.ignore(
  Effect.tryPromise(() => import("./OpenCard"))
);
