import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "@teak/shared/testing/effectTest";
import {
  affectedSpecs,
  LEAVES,
  readSpecs,
  shardsFor,
  type Spec,
} from "./affected-specs.ts";
import { Effect } from "effect";
import { ScriptServices } from "../lib/runtime.ts";

const ROOT = join(import.meta.dir, "../..");
const WEB = join(ROOT, "apps/web/src");

const spec = (file: string, text = "gotoApp"): Spec => ({ file, text });
const SPECS = [
  spec("src/journey/02-web-journey.e2e.ts"),
  spec("src/journey/03-api.e2e.ts", "teak.cards.list()"),
  spec("src/journey/04-cli.e2e.ts", "runCli()"),
  spec("src/web/revisit.e2e.ts", "gotoApp; Revisit"),
  spec("src/web/tags.e2e.ts", "gotoApp; tags"),
];

describe("affectedSpecs", () => {
  test("a changed spec runs alone", () => {
    expect(affectedSpecs(["e2e/src/web/tags.e2e.ts"], SPECS)).toEqual([
      "src/web/tags.e2e.ts",
    ]);
  });

  test("a deleted spec runs nothing in Chromium", () => {
    expect(affectedSpecs(["e2e/src/web/gone.e2e.ts"], SPECS)).toEqual([]);
  });

  test("the web app skips the journeys that never open it", () => {
    expect(affectedSpecs(["apps/web/src/lib/appRoutes.ts"], SPECS)).toEqual([
      "src/journey/02-web-journey.e2e.ts",
      "src/web/revisit.e2e.ts",
      "src/web/tags.e2e.ts",
    ]);
  });

  test("a leaf folder runs the specs that mention it, and the core", () => {
    expect(
      affectedSpecs(["apps/web/src/components/revisit/RevisitDeck.ts"], SPECS)
    ).toEqual(["src/journey/02-web-journey.e2e.ts", "src/web/revisit.e2e.ts"]);
  });

  test("one wide file runs everything", () => {
    for (const wide of [
      "apps/backend/src/worker.ts",
      "packages/shared/src/cards/tags.ts",
      "e2e/src/helpers/app.ts",
      "bun.lock",
      "a/folder/nobody/knows.ts",
      ".github/workflows/e2e.yml",
    ]) {
      expect(
        affectedSpecs(["e2e/src/web/tags.e2e.ts", wide], SPECS),
        wide
      ).toBe("all");
    }
  });

  test("the extension runs only the other suites", () => {
    expect(affectedSpecs(["apps/extension/src/popup.ts"], SPECS)).toEqual([]);
  });

  test("docs, native apps, unit tests and repo scripts run nothing", () => {
    expect(
      affectedSpecs(
        [
          "AGENTS.md",
          "apps/docs/content/docs/index.mdx",
          "apps/apple/Teak/App.swift",
          "apps/web/src/components/revisit/__tests__/RevisitDeck.test.ts",
          "scripts/repo/files.ts",
        ],
        SPECS
      )
    ).toBe("nothing");
  });
});

test("shards follow how long the specs take", () => {
  expect(shardsFor([], {})).toEqual([]);
  expect(shardsFor(["a"], { a: 400 })).toEqual([1]);
  expect(shardsFor(["a", "b", "c"], { a: 100, b: 100, c: 100 })).toEqual([
    1, 2,
  ]);
  const many = Array.from({ length: 200 }, (_, index) => `${index}`);
  expect(shardsFor(many, {})).toEqual([1, 2, 3, 4, 5, 6]);
});

test("a leaf web folder shows nowhere else", () => {
  const files = readdirSync(WEB, { recursive: true, encoding: "utf8" }).filter(
    (file) => file.endsWith(".ts") && !file.includes("__tests__")
  );
  for (const [folder, { importedBy }] of Object.entries(LEAVES)) {
    const place = `components/${folder}`;
    const importers = files.filter((file) => {
      const text = readFileSync(join(WEB, file), "utf8");
      const named = [...text.matchAll(/["'](\.{1,2}\/[^"']+)["']/g)].map(
        ([, path = ""]) => join(file, "..", path)
      );
      return (
        !file.startsWith(`${place}/`) &&
        (text.includes(`${place}/`) ||
          named.some((path) => path === place || path.startsWith(`${place}/`)))
      );
    });
    expect(
      importers.sort(),
      `${folder} shows in more places: list them in LEAVES with what their specs mention, or drop the folder from it`
    ).toEqual([...importedBy].sort());
  }
});

test("every leaf folder has specs of its own", async () => {
  const specs = await Effect.runPromise(
    readSpecs(ROOT).pipe(Effect.provide(ScriptServices))
  );
  for (const folder of Object.keys(LEAVES)) {
    const picked = affectedSpecs(
      [`apps/web/src/components/${folder}/Any.ts`],
      specs
    );
    expect(picked.length, folder).toBeGreaterThan(3);
    expect(picked.length, folder).toBeLessThan(specs.length / 2);
  }
});
