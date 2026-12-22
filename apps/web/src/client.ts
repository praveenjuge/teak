import "./lib/client-telemetry";
import { Effect } from "effect";
import { start } from "./app/start";
import { warmAfterFirstPaint } from "./lib/firstLoad";
import { reloadOnStaleChunk } from "./lib/staleChunkReload";

Effect.gen(function* () {
  yield* reloadOnStaleChunk();
  yield* Effect.forkScoped(warmAfterFirstPaint);
  // A failed start is reported there; a missing file must still reload.
  yield* Effect.ignoreCause(start);
  return yield* Effect.never;
}).pipe(Effect.scoped, Effect.runFork);
