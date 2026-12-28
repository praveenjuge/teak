import { describe, expect, test } from "@teak/shared/testing/effectTest";
import { Result } from "effect";
import {
  FIRST_LOAD_MODULES,
  firstLoadFiles,
  limitFor,
  lockable,
  lowered,
  overBudget,
  rows,
  slowStart,
  uprightLatinFonts,
  wranglerGzipBytes,
  wranglerStartupMs,
} from "./size-budget.ts";

const BUILT = {
  modules: {
    "src/client.ts": ["/app/assets/index-a.js", "/app/assets/shared-b.js"],
    "src/screens/LibraryScreen.ts": [
      "/app/assets/LibraryScreen-c.js",
      "/app/assets/shared-b.js",
    ],
    "src/screens/TagsScreen.ts": ["/app/assets/TagsScreen-d.js"],
  },
};

describe("firstLoadFiles", () => {
  test("lists the first load's files once, skipping other pages", () => {
    expect(
      Result.getOrThrow(firstLoadFiles(BUILT, FIRST_LOAD_MODULES))
    ).toEqual([
      "/app/assets/index-a.js",
      "/app/assets/shared-b.js",
      "/app/assets/LibraryScreen-c.js",
    ]);
  });

  test("throws when a module is missing, so a rename can't zero the budget", () => {
    expect(() =>
      Result.getOrThrow(firstLoadFiles(BUILT, ["src/Gone.ts"]))
    ).toThrow("no chunk for src/Gone.ts");
  });
});

describe("uprightLatinFonts", () => {
  test("takes upright faces that cover Latin, not italics or other scripts", () => {
    const css = [
      '@font-face{font-family:Allo;src:url(/app/assets/Allo-1.woff2)format("woff2");font-weight:100 900;font-style:normal}',
      '@font-face{font-family:Allo;src:url("/app/assets/Allo-Oblique-2.woff2");font-style:italic}',
      "@font-face{font-family:Allo;src:url(/app/assets/Allo-latin-3.woff2);unicode-range:U+0000-00FF,U+0131}",
      "@font-face{font-family:Allo;src:url(/app/assets/Allo-ext-4.woff2);unicode-range:U+0100-024F}",
      "@font-face{font-family:Allo;src:url(/app/assets/Allo-wild-5.woff2);unicode-range:U+00??}",
    ].join("");
    expect(uprightLatinFonts(css)).toEqual([
      "Allo-1.woff2",
      "Allo-latin-3.woff2",
      "Allo-wild-5.woff2",
    ]);
  });
});

describe("wranglerGzipBytes", () => {
  test("reads the gzip size of wrangler's Total Upload line", () => {
    expect(
      Result.getOrThrow(
        wranglerGzipBytes("Total Upload: 12937.49 KiB / gzip: 3482.67 KiB\n")
      )
    ).toBe(Math.round(3482.67 * 1024));
  });

  test("throws when wrangler changes its output", () => {
    expect(() =>
      Result.getOrThrow(wranglerGzipBytes("Uploaded teak-backend"))
    ).toThrow();
  });
});

describe("the Worker's start", () => {
  test("reads the active time of wrangler's startup profile", () => {
    expect(
      Result.getOrThrow(
        wranglerStartupMs(
          "│   Sampled time: 275.5 ms\n│   Active: 165.5 ms (including 13.6 ms garbage collection)\n│   Idle: 110.0 ms\n"
        )
      )
    ).toBe(165.5);
  });

  test("throws when wrangler changes its output", () => {
    expect(() =>
      Result.getOrThrow(wranglerStartupMs("Startup phase analysed"))
    ).toThrow("no Active line");
  });

  test("fails a start that is slow for its machine, not a slow machine", () => {
    expect(
      slowStart({ backendMs: 145, referenceMs: 144 }, 1.5)
    ).toBeUndefined();
    expect(
      slowStart({ backendMs: 290, referenceMs: 288 }, 1.5)
    ).toBeUndefined();
    expect(
      slowStart({ backendMs: 145, referenceMs: 1 }, undefined)
    ).toBeUndefined();
    expect(slowStart({ backendMs: 317, referenceMs: 144 }, 1.5)).toContain(
      "317 ms, 2.20 times the reference Worker's 144 ms, limit 1.5 times"
    );
  });
});

describe("the budget", () => {
  const budget = {
    webJs: 100_000,
    webCss: 10_000,
    font: 50_000,
    backend: 1,
    backendStartup: 1.5,
  };

  test("fails only what grew past its limit", () => {
    const all = rows({ webJs: 100_001, webCss: 10_000 }, budget);
    expect(overBudget(all).map((row) => row.metric)).toEqual(["webJs"]);
  });

  test("suggests --update once a size is well under its limit", () => {
    const all = rows({ webJs: 99_000, font: 40_000 }, budget);
    expect(lockable(all).map((row) => row.metric)).toEqual(["font"]);
  });

  test("a new limit is today's size plus 1%, rounded up to a KB", () => {
    expect(limitFor(102_400)).toBe(103_424);
  });

  test("--update only lowers, and keeps limits it didn't measure", () => {
    expect(lowered(budget, { webJs: 200_000, font: 10_240 })).toEqual({
      webJs: 100_000,
      webCss: 10_000,
      font: 11_264,
      backend: 1,
      backendStartup: 1.5,
    });
  });
});
