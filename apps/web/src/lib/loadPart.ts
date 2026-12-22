import { Effect } from "effect";
import { onlineRetry } from "./onlineRetry";

/**
 * Loads a part of the app's code for `Component.lazy`, and asks again until
 * it arrives, so a dropped connection never leaves a dialog that can't open.
 */
export const loadPart = <Module, Part>(
  load: () => Promise<Module>,
  pick: (module: Module) => Part
): Promise<Part> =>
  Effect.runPromise(
    Effect.tryPromise(load).pipe(Effect.retry(onlineRetry), Effect.map(pick))
  );
