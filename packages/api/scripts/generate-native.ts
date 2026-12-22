/**
 * Writes the native apps' `/v1` models from the Effect Schemas in this
 * package: Swift `Codable` types for apps/apple and Kotlin `@Serializable`
 * ones for apps/android, plus every operation's method, path, answer and
 * body. `__tests__/nativeModels.test.ts` fails when a committed copy is out
 * of date.
 *
 *   bun --no-env-file run packages/api/scripts/generate-native.ts
 */
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem } from "effect";
import { nativeFiles } from "./native/files";

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const files = yield* Effect.fromResult(nativeFiles());
  yield* Effect.forEach(
    files,
    ({ path, text }) =>
      fs
        .writeFileString(path, text)
        .pipe(Effect.andThen(Console.log(`Wrote ${path}`))),
    { discard: true }
  );
});

if (import.meta.main) {
  BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
}
