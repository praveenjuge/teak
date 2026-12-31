import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const SRC = new URL("../..", import.meta.url).pathname;
// A 4px ring under a 2px gap shows 2px of it, and an inset one covers no more.
const THICK_RING = /(?<!inset )0 0 0 (?:3|[5-9])px var\(--focus-ring\)/;

const css = readFileSync(new URL("../theme.css", import.meta.url), "utf8");

const block = (selector: string) => {
  const start = css.indexOf(`\n${selector} {`);
  expect(start).toBeGreaterThan(-1);
  return css.slice(start, css.indexOf("\n}", start));
};

const ALIAS = /^var\(--([\w-]+)\)$/;
const OKLCH = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/;

const token = (scope: string, name: string): [number, number, number] => {
  const prefix = `  --${name}: `;
  const line = block(scope)
    .split("\n")
    .find((entry) => entry.startsWith(prefix));
  const value = line?.slice(prefix.length).replace(/;$/, "") ?? "";
  const alias = value.match(ALIAS);
  if (alias?.[1]) {
    return token(scope, alias[1]);
  }
  const match = value.match(OKLCH);
  if (!match) {
    throw new Error(`No --${name} in ${scope}`);
  }
  return match.slice(1).map(Number) as [number, number, number];
};

// OKLCH to linear sRGB (Björn Ottosson's OKLab matrices), then WCAG
// relative luminance.
const luminance = ([l, c, h]: [number, number, number]) => {
  const a = c * Math.cos((h * Math.PI) / 180);
  const b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.396_337_777_4 * a + 0.215_803_757_3 * b) ** 3;
  const m_ = (l - 0.105_561_345_8 * a - 0.063_854_172_8 * b) ** 3;
  const s_ = (l - 0.089_484_177_5 * a - 1.291_485_548 * b) ** 3;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const r = clamp(
    4.076_741_662_1 * l_ - 3.307_711_591_3 * m_ + 0.230_969_929_2 * s_
  );
  const g = clamp(
    -1.268_438_004_6 * l_ + 2.609_757_401_1 * m_ - 0.341_319_396_5 * s_
  );
  const bl = clamp(
    -0.004_196_086_3 * l_ - 0.703_418_614_7 * m_ + 1.707_614_701 * s_
  );
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
};

const contrast = (x: [number, number, number], y: [number, number, number]) => {
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p);
  return (hi + 0.05) / (lo + 0.05);
};

describe("keyboard focus ring", () => {
  test("is at least 3:1 against the page and cards, in light and dark", () => {
    for (const scope of [":root", ".dark"]) {
      const ring = token(scope, "focus-ring");
      expect(contrast(ring, token(scope, "background"))).toBeGreaterThan(3);
      expect(contrast(ring, token(scope, "card"))).toBeGreaterThan(3);
    }
  });

  test("no control draws a thick solid ring", () => {
    const sheets = [...new Bun.Glob("**/*.css").scanSync(SRC)];
    expect(sheets.length).toBeGreaterThan(5);
    const thick = sheets.flatMap((sheet) =>
      readFileSync(`${SRC}/${sheet}`, "utf8")
        .split("\n")
        .filter((line) => THICK_RING.test(line))
        .map((line) => `${sheet}: ${line.trim()}`)
    );
    expect(thick).toEqual([]);
  });
});

describe("Teak red as text", () => {
  test("is at least 4.5:1 on the page and cards, in light and dark", () => {
    for (const scope of [":root", ".dark"]) {
      const text = token(scope, "primary-text");
      expect(contrast(text, token(scope, "background"))).toBeGreaterThan(4.5);
      expect(contrast(text, token(scope, "card"))).toBeGreaterThan(4.5);
    }
  });
});

describe("quiet text", () => {
  test("can be read on every light and dark surface it sits on", () => {
    for (const scope of [":root", ".dark"]) {
      const text = token(scope, "muted-foreground");
      for (const surface of ["background", "card", "muted", "accent"]) {
        expect(contrast(text, token(scope, surface))).toBeGreaterThan(4.5);
      }
    }
  });
});
