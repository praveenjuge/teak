/**
 * Writes `openapi.json`, the committed copy of the public API's OpenAPI
 * document that the native apps and other non-TypeScript clients port from.
 * `__tests__/openapi.test.ts` fails when it's out of date.
 */
import { join } from "node:path";
import { BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Effect, FileSystem } from "effect";
import { buildPublicApiOpenApi } from "../src/openapi/document";

export const OPENAPI_PATH = join(import.meta.dir, "..", "openapi.json");

export const openApiJson = (): string =>
  `${JSON.stringify(buildPublicApiOpenApi(), null, 2)}\n`;

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  yield* fs.writeFileString(OPENAPI_PATH, openApiJson());
  yield* Console.log(`Wrote ${OPENAPI_PATH}`);
});

if (import.meta.main) {
  BunRuntime.runMain(main.pipe(Effect.provide(BunServices.layer)));
}
