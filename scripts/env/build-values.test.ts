import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "@teak/shared/testing/effectTest";
import { $ } from "bun";
import { Effect } from "effect";
import { APP_BUILD_VALUES, GITHUB_SECRETS } from "./build-values.ts";

const ROOT = join(import.meta.dir, "../..");

const names = (contents: string[], pattern: RegExp): string[] => [
  ...new Set(
    contents.flatMap((content) =>
      [...content.matchAll(pattern)].map((match) => match[1] ?? "")
    )
  ),
];

test("GITHUB_SECRETS lists exactly the secrets the workflows read", () => {
  const dir = join(ROOT, ".github/workflows");
  const workflows = readdirSync(dir).map((file) =>
    readFileSync(join(dir, file), "utf8")
  );
  expect(
    names(workflows, /\bsecrets\.([A-Za-z_][A-Za-z0-9_]*)/g).sort()
  ).toEqual(Object.keys(GITHUB_SECRETS).sort());
});

it.live("APP_BUILD_VALUES lists exactly the values the apps inline", () =>
  Effect.gen(function* () {
    const files = (yield* Effect.promise(() =>
      $`git ls-files -- apps packages`.cwd(ROOT).quiet().text()
    ))
      .split("\n")
      .filter((file) => /\.(ts|tsx|mts|js|mjs)$/.test(file));
    const sources = files.map((file) => readFileSync(join(ROOT, file), "utf8"));
    expect(
      names(
        sources,
        /(?:import\.meta\.env|process\.env)\.((?:VITE_PUBLIC|WXT)_[A-Z0-9_]+)/g
      ).sort()
    ).toEqual(Object.keys(APP_BUILD_VALUES).sort());
  })
);
