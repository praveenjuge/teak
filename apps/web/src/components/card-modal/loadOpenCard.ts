import { Effect } from "effect";
import { onlineRetry } from "@/lib/onlineRetry";

/** The card dialog's code, which loads apart from the page. */
export const loadOpenCard = Effect.map(
  Effect.tryPromise(() => import("./OpenCard")),
  (module) => module.OpenCard
);

/** Loads it ahead of a card someone is about to open. */
export const preloadOpenCard = Effect.ignore(loadOpenCard);

export const openCardLoaded = () =>
  Effect.runPromise(Effect.retry(loadOpenCard, onlineRetry));
