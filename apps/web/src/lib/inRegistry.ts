import { Effect } from "effect";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

/** A command's work on the app's Atoms, for its layer. */
export const inRegistry = <A>(
  run: (args: A) => Effect.Effect<unknown, never, AtomRegistry.AtomRegistry>
) =>
  Effect.map(
    AtomRegistry.AtomRegistry,
    (registry) => (args: A) =>
      Effect.asVoid(
        Effect.provideService(run(args), AtomRegistry.AtomRegistry, registry)
      )
  );
