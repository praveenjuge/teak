import { describe, expect, test } from "bun:test";
import { join, relative } from "node:path";
import {
  APP_API_FUNCTIONS,
  type AppApiFunctionName,
  type AppApiKind,
  appApiFunctionFor,
  appApiOperationId,
  appApiPath,
} from "../../packages/convex/shared/appApiContract";
import {
  APP_OPENAPI_PATH,
  buildAppOpenApi,
  kindOf,
  loadFunction,
} from "../app-api/openapi";

// The app API (packages/convex/shared/appApiContract.ts) must take every
// Convex function the web, Apple and Android apps call, so each app can move
// off the Convex client onto HTTP without losing a call.

const REPO = join(import.meta.dir, "../..");
const WEB_SOURCE = join(REPO, "apps/web/src");
const NATIVE_FUNCTION_FILES = [
  "apps/apple/Packages/TeakKit/Sources/TeakCore/Backend/ConvexFunctions.swift",
  "apps/android/core/data/src/main/kotlin/com/praveenjuge/teak/core/data/convex/ConvexFunctions.kt",
];
const NATIVE_FUNCTION = /ConvexFunction[^(\n]*\("([\w/]+:\w+)"/g;
// `api.card.linkCheck.getLinkCheck` → "card/linkCheck:getLinkCheck". Other
// objects named `api` (the CSS highlight registry) name no function, so
// only names that resolve to a public Convex function count.
const WEB_REFERENCE = /\bapi\.([\w.]+)/g;

const webCandidates = async (): Promise<Map<string, string>> => {
  const found = new Map<string, string>();
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan({
    absolute: true,
    cwd: WEB_SOURCE,
  })) {
    for (const [, path = ""] of (await Bun.file(file).text()).matchAll(
      WEB_REFERENCE
    )) {
      const parts = path.split(".");
      const name = parts.pop() ?? "";
      if (parts.length) {
        found.set(`${parts.join("/")}:${name}`, relative(REPO, file));
      }
    }
  }
  return found;
};

const isPublicFunction = async (name: string): Promise<boolean> => {
  try {
    return Boolean((await loadFunction(name))?.isPublic);
  } catch {
    // No such module: not a function name.
    return false;
  }
};

const appCalls = async (): Promise<Map<string, string>> => {
  const calls = new Map<string, string>();
  for (const [name, file] of await webCandidates()) {
    if (await isPublicFunction(name)) {
      calls.set(name, file);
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
  test("takes every Convex function the apps call, and only those", async () => {
    const calls = await appCalls();
    const missing = [...calls]
      .filter(([name]) => !names.includes(name as AppApiFunctionName))
      .map(([name, file]) => `${name} (called in ${file})`);
    const uncalled = names.filter((name) => !calls.has(name));
    expect({ missing, uncalled }).toEqual({ missing: [], uncalled: [] });
  });

  test.each(functions)("%s is a public %s", async (name, kind) => {
    const fn = await loadFunction(name);
    expect(fn?.isPublic).toBe(true);
    expect(fn && kindOf(fn)).toBe(kind);
  });

  test.each(names)("%s declares what it returns", async (name) => {
    const returns = (await loadFunction(name))?.exportReturns() ?? null;
    expect(returns).not.toBeNull();
    expect(JSON.parse(returns ?? "{}").type).not.toBe("any");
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

  test("openapi.json is current (bun run scripts/app-api/openapi.ts)", async () => {
    const committed = await Bun.file(APP_OPENAPI_PATH).json();
    expect(committed).toEqual(
      JSON.parse(JSON.stringify(await buildAppOpenApi()))
    );
  });
});
