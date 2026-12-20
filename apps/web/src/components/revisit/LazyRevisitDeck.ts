import { Effect } from "effect";
import { onDemand } from "../../lib/lazyWithPreload";

/** The revisit deck, loaded the first time someone revisits. */
export const LazyRevisitDeck = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./ConnectedRevisitDeck")),
    (module) => module.ConnectedRevisitDeck
  )
);
