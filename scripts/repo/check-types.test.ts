import { describe, expect, test } from "bun:test";
import { typecheckProjects } from "./check-types.ts";

describe("the projects a typecheck script names", () => {
  test("a bare tsc checks the workspace's own project", () => {
    expect(typecheckProjects("effect-tsgo tsc --noEmit")).toEqual(["."]);
  });

  test("each -p is a project, and other commands are not", () => {
    expect(
      typecheckProjects(
        "bun run generate && effect-tsgo tsc --noEmit && effect-tsgo tsc -p fetcher --noEmit && effect-tsgo tsc -p tsconfig.worker.json && blume check --strict"
      )
    ).toEqual([".", "fetcher", "tsconfig.worker.json"]);
  });

  test("a workspace with no typecheck script has none", () => {
    expect(typecheckProjects("")).toEqual([]);
  });
});
