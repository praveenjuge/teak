// Renders Vadivam icons from the pinned `vadivam` package's fonts as Xcode
// custom symbols (an asset catalog of `.symbolset`s), for the Apple app:
// apps/apple/scripts/vadivam-symbols.ts names the icons and writes them.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { Data, Result } from "effect";
import { create } from "fontkitten";

/** An icon's box in the 100 pt template: 18 pt beside 17 pt body text. */
const SIZE = 106;
const BASELINE = 1126;
const CAPLINE = 1055.54;
const LEFT = 1346;
const MIDDLE = (BASELINE + CAPLINE) / 2;

const require = createRequire(import.meta.url);
const fontDirectory = join(
  dirname(require.resolve("vadivam/package.json")),
  "dist/font"
);

export class SymbolUnavailable extends Data.TaggedError("SymbolUnavailable")<{
  readonly message: string;
}> {}
const unavailable = (message: string) =>
  Result.fail(new SymbolUnavailable({ message }));

const PATH_COMMANDS: Record<string, (points: string[]) => string> = {
  moveTo: (points) => `M${points[0]}`,
  lineTo: (points) => `L${points[0]}`,
  quadraticCurveTo: (points) => `Q${points.join(" ")}`,
  bezierCurveTo: (points) => `C${points.join(" ")}`,
  closePath: () => "Z",
};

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
    return unavailable(`${file}.woff2 is a font collection`);
  }
  const scale = SIZE / font.unitsPerEm;
  const point = (x: number, y: number) =>
    `${round(LEFT + x * scale)} ${round(MIDDLE + (font.unitsPerEm / 2 - y) * scale)}`;
  const drawn = ({ command, args }: { command: string; args: number[] }) => {
    const points: string[] = [];
    for (let i = 0; i < args.length; i += 2) {
      points.push(point(args[i], args[i + 1]));
    }
    const draw = PATH_COMMANDS[command];
    return draw
      ? Result.succeed(draw(points))
      : unavailable(`Unknown path command ${command}`);
  };
  return Result.succeed((name: string) => {
    const codepoint = codepoints.get(name);
    return codepoint === undefined
      ? unavailable(`Vadivam has no ${file} icon named ${name}`)
      : Result.map(
          Result.all(
            font.glyphForCodePoint(codepoint).path.commands.map(drawn)
          ),
          (commands) => commands.join("")
        );
  });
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

export const checkSymbolCatalog = (
  outline: string[],
  solid: string[]
): Result.Result<Map<string, string>, SymbolUnavailable> =>
  Result.gen(function* () {
    const files = new Map<string, string>();
    const info = { author: "xcode", version: 1 };
    files.set("Contents.json", `${JSON.stringify({ info }, null, 2)}\n`);
    const styles = [
      { file: "vadivam", names: outline, suffix: "" },
      { file: "vadivam-solid", names: solid, suffix: "-solid" },
    ];
    for (const { file, names, suffix } of styles) {
      const glyph = yield* loadStyle(file);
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
        files.set(
          `${symbol}.symbolset/${symbol}.svg`,
          template(yield* glyph(name))
        );
      }
    }
    return files;
  });

/** `checkSymbolCatalog` for the Apple app's script: throws its failure. */
export const renderSymbolCatalog = (outline: string[], solid: string[]) =>
  Result.getOrThrow(checkSymbolCatalog(outline, solid));
