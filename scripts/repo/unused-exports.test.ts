import { expect, test } from "bun:test";
import { join } from "node:path";

// An export from a shared package that nothing reads still costs a rename, a
// format and a read. This finds one by name: an export no other file mentions
// and its own file doesn't use either.

const ROOT = join(import.meta.dir, "../..");
const PACKAGES = /^packages\/(?:shared|api\/src)\//;
const CODE = /\.(?:[cm]?[jt]sx?|astro|mdx)$/;
const TEST =
  /(?:^|\/)(?:__tests__|tests?|e2e)\/|\.(?:test|e2e|test-utils)\.[jt]sx?$/;
const EXPORT =
  /^export (?:abstract )?(?:async )?(?:const|function\*?|type|interface|class) ([\w$]+)/gm;

/** Read only by tests, on purpose. */
const FOR_TESTS: Record<string, string> = {
  APP_ONLY_CARD_ERROR_CODES: "a fact public-parity.test.ts checks",
  CARD_ID_LOOKUP_PARAM: "a fact openapi.test.ts checks",
  checkTranslationCall: "checks the native apps' translation calls",
  findTranslationCalls: "finds the native apps' translation calls",
  isAppVersionBelow: "writes the rows the native apps' update check is held to",
  randomOf: "gives the tests that try things at random their choices",
  resetAnalytics: "puts the module back between tests",
  resetClientTelemetry: "puts the module back between tests",
};

const wordsOf = (source: string) => source.match(/[\w$]+/g) ?? [];

const unusedExports = (sources: ReadonlyMap<string, string>): string[] => {
  const readers = new Map<string, Set<string>>();
  for (const [path, source] of sources) {
    if (TEST.test(path)) {
      continue;
    }
    for (const word of new Set(wordsOf(source))) {
      const paths = readers.get(word);
      if (paths) {
        paths.add(path);
      } else {
        readers.set(word, new Set([path]));
      }
    }
  }
  return [...sources].flatMap(([path, source]) => {
    if (TEST.test(path) || !PACKAGES.test(path)) {
      return [];
    }
    const words = wordsOf(source);
    return [...source.matchAll(EXPORT)]
      .map(([, name = ""]) => name)
      .filter(
        (name) =>
          readers.get(name)?.size === 1 &&
          words.filter((word) => word === name).length === 1
      )
      .map((name) => `${path}: ${name}`);
  });
};

test("an export only its own line or a test names is unused", () => {
  expect(
    unusedExports(
      new Map([
        [
          "packages/shared/a.ts",
          "export const dead = 1;\nexport const own = 2;\nexport type Read = typeof own;",
        ],
        ["packages/shared/__tests__/a.test.ts", "dead"],
        ["apps/web/src/b.ts", "Read"],
      ])
    )
  ).toEqual(["packages/shared/a.ts: dead"]);
});

test("the shared packages export nothing unused", async () => {
  const paths = (await Bun.$`git ls-files -z`.cwd(ROOT).quiet().text())
    .split("\0")
    .filter((path) => CODE.test(path));
  const sources = new Map(
    await Promise.all(
      paths.map(async (path): Promise<[string, string]> => {
        const file = Bun.file(join(ROOT, path));
        // A file deleted but not yet committed is still tracked.
        return [path, (await file.exists()) ? await file.text() : ""];
      })
    )
  );
  const unused = unusedExports(sources);
  const nameOf = (entry: string) => entry.slice(entry.indexOf(": ") + 2);
  // Delete an export listed here, with its tests.
  expect(unused.filter((entry) => !(nameOf(entry) in FOR_TESTS))).toEqual([]);
  // Every exception still needs to be one.
  expect(unused.map(nameOf).sort()).toEqual(Object.keys(FOR_TESTS).sort());
});
