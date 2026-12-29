import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { DEVELOPER_TOOLS, TILES } from "./apps-page";
import { SIGN_UP_URL } from "./app-entry";
import { GET_TEAK, getTeakScript } from "./get-teak";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const inPublic = (src: string) => new URL(`public${src}`, root);

/** Width and height of a lossy, lossless or extended WebP. */
const webpSize = (bytes: Buffer): [number, number] => {
  const kind = bytes.toString("ascii", 12, 16);
  if (kind === "VP8X") {
    return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
  }
  if (kind === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return [(bits % 2 ** 14) + 1, (Math.floor(bits / 2 ** 14) % 2 ** 14) + 1];
  }
  return [bytes.readUInt16LE(26) % 2 ** 14, bytes.readUInt16LE(28) % 2 ** 14];
};

describe("apps page tiles", () => {
  test("the page draws its tiles and tools from this list", () => {
    const grid = read("components/AppsGrid.astro");
    expect(grid).toContain("TILES.map");
    expect(grid).toContain("DEVELOPER_TOOLS.map");
  });

  test("every app shows a picture with alt text, at the file's own size", () => {
    for (const tile of TILES) {
      expect(tile.pictures.length).toBeGreaterThan(0);
      for (const picture of tile.pictures) {
        expect(picture.alt).not.toBe("");
        expect([
          picture.src,
          ...webpSize(readFileSync(inPublic(picture.src))),
        ]).toEqual([picture.src, picture.width, picture.height]);
      }
    }
  });

  test("every icon and badge exists", () => {
    const files = [
      ...TILES.flatMap((tile) =>
        tile.links.map((link) => link.badge?.src ?? link.icon ?? "")
      ),
      ...DEVELOPER_TOOLS.map((tool) => tool.icon),
    ];
    expect(files.filter((src) => !(src && existsSync(inPublic(src))))).toEqual(
      []
    );
  });

  test("App Store and Google Play links use the stores' own badges", () => {
    const plain = TILES.filter((tile) => !tile.name.includes("Safari"))
      .flatMap((tile) => tile.links)
      .filter((link) => /apps\.apple\.com|play\.google\.com/.test(link.href))
      .filter((link) => !link.badge);
    expect(plain).toEqual([]);
  });

  test("a tile with one link is clickable all over", () => {
    const grid = read("components/AppsGrid.astro");
    expect(grid).toContain('"tile-single": tile.links.length === 1');
    expect(grid).toMatch(/\.tile-single \{[^}]*position: relative/);
    expect(grid).toMatch(
      /\.tile-single :is\(\.tile-link, \.badge-link\)::after \{[^}]*position: absolute;\s*inset: 0;/
    );
  });

  test("tiles fill their rows on a wide screen", () => {
    const columns = { wide: 8, third: 4, half: 6 };
    let used = 0;
    for (const tile of TILES) {
      used += columns[tile.size];
      expect(used).toBeLessThanOrEqual(12);
      used %= 12;
    }
    expect(used).toBe(0);
  });
});

describe("the main button", () => {
  const press = (
    navigator: {
      maxTouchPoints?: number;
      platform?: string;
      userAgent: string;
      userAgentData?: object;
    },
    search = ""
  ) => {
    const attributes = new Set(["data-app-entry"]);
    const link = {
      href: SIGN_UP_URL,
      removeAttribute: (name: string) => attributes.delete(name),
      textContent: "Start free →",
    };
    new Function("document", "navigator", "location", getTeakScript())(
      { querySelector: () => link },
      { maxTouchPoints: 0, platform: "", ...navigator },
      { search }
    );
    return {
      appEntry: attributes.has("data-app-entry"),
      href: link.href,
      label: link.textContent,
    };
  };
  const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
  const chromium = { brands: [{ brand: "Chromium" }], platform: "Windows" };

  test.each([
    ["ios", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 27_0)" }],
    ["ipad", { userAgent: MAC, platform: "MacIntel", maxTouchPoints: 5 }],
    ["mac", { userAgent: MAC, platform: "MacIntel" }],
    ["android", { userAgent: "Mozilla/5.0 (Linux; Android 17; Pixel 9)" }],
    ["chrome", { userAgent: "Windows Chrome", userAgentData: chromium }],
    ["firefox", { userAgent: "Windows Gecko Firefox/150.0" }],
  ] as const)("offers the right app on %s", (device, navigator) => {
    expect(press(navigator)).toEqual({ ...GET_TEAK[device], appEntry: false });
  });

  test("stays Start free on a device without an app", () => {
    expect(press({ userAgent: "Linux Other/1.0" })).toEqual({
      appEntry: true,
      href: SIGN_UP_URL,
      label: "Start free →",
    });
  });

  test("?platform= shows another device's button, and only a known one", () => {
    const linux = { userAgent: "Linux Other/1.0" };
    expect(press(linux, "?platform=android").label).toBe(
      GET_TEAK.android.label
    );
    expect(press(linux, "?platform=constructor").label).toBe("Start free →");
  });

  test("the script comes right after the button, so the label never flashes", () => {
    expect(read("pages/apps.astro")).toMatch(
      /data-get-teak[^>]*>[^<]*<\/a>\s*<script is:inline set:html=\{getTeakScript\(\)\}/
    );
  });
});
