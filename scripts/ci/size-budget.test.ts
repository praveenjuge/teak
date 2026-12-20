import { describe, expect, test } from "@teak/effect-test";
import {
  limitFor,
  linkedStylesheets,
  lockable,
  lowered,
  manifestPreloads,
  overBudget,
  rows,
  uprightLatinFonts,
  wranglerGzipBytes,
} from "./size-budget.ts";

const MANIFEST = `// \\0tanstack-start-manifest:v
var tsrStartManifest = () => ({ routes: {
\t__root__: {
\t\tfilePath: "/x/src/routes/__root.tsx",
\t\tchildren: ["/_app"],
\t\tpreloads: [
\t\t\t"/app/assets/index-a.js",
\t\t\t"/app/assets/shared-b.js"
\t\t]
\t},
\t"/_app": {
\t\tpreloads: ["/app/assets/shared-b.js", "/app/assets/app-c.js"]
\t},
\t"/_app/settings": {
\t\tpreloads: ["/app/assets/settings-d.js"]
\t},
\t"/_app/": {
\t\tchildren: void 0,
\t\tpreloads: ["/app/assets/library-e.js"]
\t}
} });
export { tsrStartManifest };`;

describe("manifestPreloads", () => {
  test("lists the first-load routes' preloads once, skipping other routes", () => {
    expect(manifestPreloads(MANIFEST, ["__root__", "/_app", "/_app/"])).toEqual(
      [
        "/app/assets/index-a.js",
        "/app/assets/shared-b.js",
        "/app/assets/app-c.js",
        "/app/assets/library-e.js",
      ]
    );
  });

  test("throws when a route is missing, so a renamed route can't zero the budget", () => {
    expect(() => manifestPreloads(MANIFEST, ["/_gone"])).toThrow(
      "no /_gone route"
    );
  });
});

describe("linkedStylesheets", () => {
  test("counts head stylesheets, not a lazy chunk's preload list", () => {
    const source =
      'const css=`/app/assets/globals-X.css`;__vitePreload(()=>import("./m.js"),["app/assets/m.js","app/assets/Modal-Y.css"]);';
    expect(linkedStylesheets(source)).toEqual(["/app/assets/globals-X.css"]);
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
      wranglerGzipBytes("Total Upload: 12937.49 KiB / gzip: 3482.67 KiB\n")
    ).toBe(Math.round(3482.67 * 1024));
  });

  test("throws when wrangler changes its output", () => {
    expect(() => wranglerGzipBytes("Uploaded teak-backend")).toThrow();
  });
});

describe("the budget", () => {
  const budget = { webJs: 100_000, webCss: 10_000, font: 50_000, backend: 1 };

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
    });
  });
});
