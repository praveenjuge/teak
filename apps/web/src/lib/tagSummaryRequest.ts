import { Effect, Schedule } from "effect";
import * as Atom from "effect/reactivity/Atom";
import { v1Mutation } from "./appQueries";
import { appStoreAtom, mutation } from "./appStore/store";

const RETRY_AFTER = "30 seconds";
const RETRIES = 2;

/**
 * Asks for the account's first tag summary while something shows this Atom,
 * and again a little later when that fails.
 */
export const requestTagSummaryAtom = Atom.readable((get) => {
  const store = get(appStoreAtom);
  if (!store || typeof window === "undefined") {
    return null;
  }
  const asking = Effect.runFork(
    mutation(store, v1Mutation("requestTagSummary"), {}).pipe(
      Effect.retry({ schedule: Schedule.spaced(RETRY_AFTER), times: RETRIES }),
      Effect.ignore
    )
  );
  get.addFinalizer(() => {
    asking.interruptUnsafe();
  });
  return null;
});
