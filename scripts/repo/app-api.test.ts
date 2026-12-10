import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  APP_API_FUNCTIONS,
  APP_API_ROUTES,
  type AppApiFunctionName,
  appApiFunctionFor,
  appApiPath,
} from "@teak/shared/appApiContract";

// The app API (packages/shared/appApiContract.ts) serves only what Apple and
// Android builds older than 1.1.0 call; the web and newer native builds call
// `/v1`, so no app source in the repo may call it.

const REPO = join(import.meta.dir, "../..");
const APP_SOURCES = ["apps/web/src", "apps/apple", "apps/android"];
// A path string that starts with `/app/`, a native AppFunction, or the web
// importing the app API's function references.
const APP_API_CALL =
  /["'`]\/app\/[a-z]|\bAppFunction\b|@teak\/shared\/appApi["']/;

describe("app API", () => {
  test("no app in the repo calls it", async () => {
    const callers: string[] = [];
    for (const root of APP_SOURCES) {
      for await (const file of new Bun.Glob("**/*.{ts,tsx,swift,kt}").scan({
        absolute: true,
        cwd: join(REPO, root),
      })) {
        if (APP_API_CALL.test(await Bun.file(file).text())) {
          callers.push(file.slice(REPO.length + 1));
        }
      }
    }
    expect(callers).toEqual([]);
  });

  test("routes each served function to its own path, and nothing else", () => {
    const names = APP_API_ROUTES as readonly AppApiFunctionName[];
    expect(new Set(names.map(appApiPath)).size).toBe(names.length);
    for (const name of names) {
      expect(appApiFunctionFor(appApiPath(name))).toEqual({
        kind: APP_API_FUNCTIONS[name],
        name,
      });
    }
    // A function only `/v1` runs is not served on its old path.
    expect(appApiFunctionFor(appApiPath("apiKeys:listUserApiKeys"))).toBeNull();
    expect(appApiFunctionFor("/app/cards")).toBeNull();
    expect(appApiFunctionFor("/app/cards/getCard/")).toBeNull();
  });
});
