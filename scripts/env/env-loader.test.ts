import { describe, expect, layer, test } from "@teak/shared/testing/effectTest";
import { Effect, FileSystem } from "effect";
import { ScriptServices } from "../lib/runtime.ts";
import {
  loadTargetEnv,
  parseDotenvContent,
  parseDotenvValue,
} from "./env-loader.ts";

describe("env-loader", () => {
  test("parser handles quotes, comments, blanks, and CRLF", () => {
    const parsed = parseDotenvContent(
      "# comment\r\nEMPTY=\r\nPLAIN=abc\r\nSINGLE='a b'\r\nDOUBLE=\"c d\"\r\n"
    );
    expect(parsed.values.get("PLAIN")).toBe("abc");
    expect(parsed.values.get("SINGLE")).toBe("a b");
    expect(parsed.values.get("DOUBLE")).toBe("c d");
    expect(parsed.values.get("EMPTY")).toBe("");
    expect(parsed.names).toContain("PLAIN");
  });

  test("parser drops inline comments from unquoted values only", () => {
    const parsed = parseDotenvContent(
      'TEAK_DEV_APP_URL=http://localhost:3000 # main checkout\nHASH=a#b\nQUOTED="c # d"\n'
    );
    expect(parsed.values.get("TEAK_DEV_APP_URL")).toBe("http://localhost:3000");
    expect(parsed.values.get("HASH")).toBe("a#b");
    expect(parsed.values.get("QUOTED")).toBe("c # d");
  });

  test("parser is first-wins and trims keys", () => {
    expect(parseDotenvValue("A=first\nA=second\n", "A")).toBe("first");
    expect(parseDotenvValue("  B =x\n", "B")).toBe("x");
    expect(parseDotenvValue("A=1\n", "MISSING")).toBeUndefined();
  });
});

layer(ScriptServices)("loadTargetEnv", (it) => {
  it.effect("reads only declared files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "teak-loader-",
      });
      yield* fs.makeDirectory(`${root}/apps/web`, { recursive: true });
      yield* fs.writeFileString(
        `${root}/apps/web/.env.local`,
        "VITE_PUBLIC_API_URL=http://127.0.0.1:3210\n"
      );
      yield* fs.writeFileString(
        `${root}/.env.local`,
        "POISON=should-not-load\n"
      );
      const loaded = yield* loadTargetEnv("web", root);
      expect(loaded.values.get("VITE_PUBLIC_API_URL")).toBe(
        "http://127.0.0.1:3210"
      );
      expect(loaded.values.has("POISON")).toBe(false);
      expect(loaded.files).toEqual([
        {
          exists: true,
          names: ["VITE_PUBLIC_API_URL"],
          path: "apps/web/.env.local",
        },
      ]);
    })
  );

  it.effect("a missing file loads nothing", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({
        prefix: "teak-loader-",
      });
      const loaded = yield* loadTargetEnv("extension", root);
      expect(loaded.files).toEqual([
        { exists: false, names: [], path: "apps/extension/.env.local" },
      ]);
      expect(loaded.values.size).toBe(0);
    })
  );
});
