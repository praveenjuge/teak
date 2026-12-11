/**
 * Writes `openapi.json`, the committed copy of the public API's OpenAPI
 * document that the native apps and other non-TypeScript clients port from.
 * `__tests__/openapi.test.ts` fails when it's out of date.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildPublicApiOpenApi } from "../src/openapi/document";

export const OPENAPI_PATH = join(import.meta.dir, "..", "openapi.json");

export const openApiJson = (): string =>
  `${JSON.stringify(buildPublicApiOpenApi(), null, 2)}\n`;

if (import.meta.main) {
  writeFileSync(OPENAPI_PATH, openApiJson());
  console.log(`Wrote ${OPENAPI_PATH}`);
}
