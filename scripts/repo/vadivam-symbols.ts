// Renders Vadivam icons from the pinned `vadivam` package's fonts as Xcode
// custom symbols (an asset catalog of `.symbolset`s), for the Apple app:
// apps/apple/scripts/vadivam-symbols.ts names the icons and writes them.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { create } from "fontkitten";

// The SF Symbols template's medium scale: its cap height is 70.46 units, and a
// 24-unit Vadivam canvas spans 94, so the 2px stroke lands near SF's regular weight.
const SIZE = 94;
const BASELINE = 1126;
const CAPLINE = 1055.54;
const LEFT = 1346;
const MIDDLE = (BASELINE + CAPLINE) / 2;

const require = createRequire(import.meta.url);
const fontDirectory = join(
  dirname(require.resolve("vadivam/package.json")),
  "dist/font"
);

const round = (value: number) => Number(value.toFixed(3));

function loadStyle(file: string) {
  const css = readFileSync(join(fontDirectory, `${file}.css`), "utf8");
  const codepoints = new Map(
    [
      ...css.matchAll(
        /\.vadivam-icon-([a-z0-9-]+)::before \{ content: "\\([0-9a-f]+)"; \}/g
      ),
    ].map(([, name, hex]) => [name, Number.parseInt(hex, 16)])
  );
  const font = create(readFileSync(join(fontDirectory, `${file}.woff2`)));
  if (font.isCollection) {
    throw new Error(`${file}.woff2 is a font collection`);
  }
  return (name: string) => {
    const codepoint = codepoints.get(name);
    if (codepoint === undefined) {
      throw new Error(`Vadivam has no ${file} icon named ${name}`);
    }
    const scale = SIZE / font.unitsPerEm;
    // Font units run up from the baseline; the template's run down.
    const point = (x: number, y: number) =>
      `${round(LEFT + x * scale)} ${round(MIDDLE + (font.unitsPerEm / 2 - y) * scale)}`;
    return font
      .glyphForCodePoint(codepoint)
      .path.commands.map(
        ({ command, args }: { command: string; args: number[] }) => {
          const points: string[] = [];
          for (let i = 0; i < args.length; i += 2) {
            points.push(point(args[i], args[i + 1]));
          }
          switch (command) {
            case "moveTo":
              return `M${points[0]}`;
            case "lineTo":
              return `L${points[0]}`;
            case "quadraticCurveTo":
              return `Q${points.join(" ")}`;
            case "bezierCurveTo":
              return `C${points.join(" ")}`;
            case "closePath":
              return "Z";
            default:
              throw new Error(`Unknown path command ${command}`);
          }
        }
      )
      .join("");
  };
}

const template = (path: string) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="3300" height="2200">
 <g id="Notes">
  <text id="template-version" x="3036" y="2001" style="font-family:'LucidaGrande','Lucida Grande',sans-serif;font-size:13px;text-anchor:end">Template v.3.0</text>
 </g>
 <g id="Guides">
  <line id="Baseline-S" x1="263" x2="3036" y1="696" y2="696" style="fill:none;stroke:#27aae1;opacity:1;stroke-width:0.5;"/>
  <line id="Capline-S" x1="263" x2="3036" y1="625.541" y2="625.541" style="fill:none;stroke:#27aae1;opacity:1;stroke-width:0.5;"/>
  <line id="Baseline-M" x1="263" x2="3036" y1="${BASELINE}" y2="${BASELINE}" style="fill:none;stroke:#27aae1;opacity:1;stroke-width:0.5;"/>
  <line id="Capline-M" x1="263" x2="3036" y1="${CAPLINE}" y2="${CAPLINE}" style="fill:none;stroke:#27aae1;opacity:1;stroke-width:0.5;"/>
  <line id="Baseline-L" x1="263" x2="3036" y1="1556" y2="1556" style="fill:none;stroke:#27aae1;opacity:1;stroke-width:0.5;"/>
  <line id="Capline-L" x1="263" x2="3036" y1="1485.54" y2="1485.54" style="fill:none;stroke:#27aae1;opacity:1;stroke-width:0.5;"/>
  <line id="left-margin-Regular-M" x1="${LEFT}" x2="${LEFT}" y1="1030.79" y2="1150.12" style="fill:none;stroke:#00ac8b;opacity:1;stroke-width:0.5;"/>
  <line id="right-margin-Regular-M" x1="${LEFT + SIZE}" x2="${LEFT + SIZE}" y1="1030.79" y2="1150.12" style="fill:none;stroke:#00ac8b;opacity:1;stroke-width:0.5;"/>
 </g>
 <g id="Symbols">
  <g id="Regular-M">
   <path d="${path}"/>
  </g>
 </g>
</svg>
`;

/** Every file the catalog holds, by path relative to it. */
export function renderSymbolCatalog(
  outline: string[],
  solid: string[]
): Map<string, string> {
  const files = new Map<string, string>();
  const info = { author: "xcode", version: 1 };
  files.set("Contents.json", `${JSON.stringify({ info }, null, 2)}\n`);
  const styles = [
    { file: "vadivam", names: outline, suffix: "" },
    { file: "vadivam-solid", names: solid, suffix: "-solid" },
  ];
  for (const { file, names, suffix } of styles) {
    const glyph = loadStyle(file);
    for (const name of [...new Set(names)].sort()) {
      const symbol = `${name}${suffix}`;
      const contents = {
        info,
        symbols: [{ filename: `${symbol}.svg`, idiom: "universal" }],
      };
      files.set(
        `${symbol}.symbolset/Contents.json`,
        `${JSON.stringify(contents, null, 2)}\n`
      );
      files.set(`${symbol}.symbolset/${symbol}.svg`, template(glyph(name)));
    }
  }
  return files;
}
