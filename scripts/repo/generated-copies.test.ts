import { expect, test } from "bun:test";
import { staleCopies } from "./generated-copies";

// Each copy is generated from its source; regenerate with `bun run generate`.
// Writing the API's types from its OpenAPI document takes seconds on CI.
test("every generated copy matches its source", async () => {
  expect(await staleCopies()).toEqual([]);
}, 30_000);
