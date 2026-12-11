/**
 * Writes the native apps' `/v1` models from the Effect Schemas in this
 * package: Swift `Codable` types for apps/apple and Kotlin `@Serializable`
 * ones for apps/android, plus every operation's method, path, answer and
 * body. `__tests__/nativeModels.test.ts` fails when a committed copy is out
 * of date.
 *
 *   bun --no-env-file run packages/api/scripts/generate-native.ts
 */
import { writeFileSync } from "node:fs";
import { nativeFiles } from "./native/files";

if (import.meta.main) {
  for (const file of nativeFiles()) {
    writeFileSync(file.path, file.text);
    console.log(`Wrote ${file.path}`);
  }
}
