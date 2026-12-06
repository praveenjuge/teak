import { expect, test } from "bun:test";
import { staleCopies } from "./generated-copies";

// Each copy is generated from its source; regenerate with `bun run generate`.
test("every generated copy matches its source", async () => {
  expect(await staleCopies()).toEqual([]);
});
