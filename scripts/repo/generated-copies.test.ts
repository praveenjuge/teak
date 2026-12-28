import { expect, layer } from "@teak/shared/testing/effectTest";
import { Effect } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import { staleCopies } from "./generated-copies.ts";

layer(ScriptServices, { excludeTestServices: true })((it) => {
  // Each copy is generated from its source; regenerate with `bun run generate`.
  it.effect(
    "every generated copy matches its source",
    () =>
      Effect.gen(function* () {
        expect(yield* staleCopies()).toEqual([]);
      }),
    30_000
  );
});
