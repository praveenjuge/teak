import { describe, expect, test } from "bun:test";
import { join, relative } from "node:path";
import { api } from "@teak/shared/appApi";
import {
  APP_API_FUNCTIONS,
  type AppApiFunctionName,
  type AppApiKind,
  appApiFunctionFor,
  appApiOperationId,
  appApiPath,
} from "@teak/shared/appApiContract";

// The app API (packages/shared/appApiContract.ts) must take every function
// the web, Apple and Android apps call, and only those.

const REPO = join(import.meta.dir, "../..");
const WEB_SOURCE = join(REPO, "apps/web/src");
const NATIVE_FUNCTION_FILES = [
  "apps/apple/Packages/TeakKit/Sources/TeakCore/Backend/AppFunctions.swift",
  "apps/android/core/data/src/main/kotlin/com/praveenjuge/teak/core/data/api/AppFunctions.kt",
];
const NATIVE_FUNCTION = /AppFunction[^(\n]*\("([\w/]+:\w+)"/g;
// `api.card.linkCheck.getLinkCheck` → "card/linkCheck:getLinkCheck". Other
// objects named `api` (the CSS highlight registry) name no function, so only
// names the shared `api` references hold count.
const WEB_REFERENCE = /\bapi\.([\w.]+)/g;

const referenceNames = (node: unknown): string[] =>
  typeof node === "string"
    ? [node]
    : Object.values(node as Record<string, unknown>).flatMap(referenceNames);
const API_REFERENCES = new Set(referenceNames(api));

const appCalls = async (): Promise<Map<string, string>> => {
  const calls = new Map<string, string>();
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan({
    absolute: true,
    cwd: WEB_SOURCE,
  })) {
    for (const [, path = ""] of (await Bun.file(file).text()).matchAll(
      WEB_REFERENCE
    )) {
      const parts = path.split(".");
      const name = `${parts.slice(0, -1).join("/")}:${parts.at(-1)}`;
      if (parts.length > 1 && API_REFERENCES.has(name)) {
        calls.set(name, relative(REPO, file));
      }
    }
  }
  for (const file of NATIVE_FUNCTION_FILES) {
    for (const [, name = ""] of (
      await Bun.file(join(REPO, file)).text()
    ).matchAll(NATIVE_FUNCTION)) {
      calls.set(name, file);
    }
  }
  return calls;
};

const functions = Object.entries(APP_API_FUNCTIONS) as [
  AppApiFunctionName,
  AppApiKind,
][];
const names = functions.map(([name]) => name);

describe("app API", () => {
  test("takes every function the apps call, and only those", async () => {
    const calls = await appCalls();
    const missing = [...calls]
      .filter(([name]) => !names.includes(name as AppApiFunctionName))
      .map(([name, file]) => `${name} (called in ${file})`);
    const uncalled = names.filter((name) => !calls.has(name));
    expect({ missing, uncalled }).toEqual({ missing: [], uncalled: [] });
  });

  test("routes each path to its own function", () => {
    expect(new Set(names.map(appApiPath)).size).toBe(names.length);
    expect(new Set(names.map(appApiOperationId)).size).toBe(names.length);
    for (const [name, kind] of functions) {
      expect(appApiFunctionFor(appApiPath(name))).toEqual({ kind, name });
    }
    expect(appApiFunctionFor("/app/cards")).toBeNull();
    expect(appApiFunctionFor("/app/cards/getCard/")).toBeNull();
  });
});
