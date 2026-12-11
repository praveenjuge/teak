/**
 * Writes the Vadivam icons the Apple apps use as custom symbols into
 * `Shared/Vadivam.xcassets`, from the fonts in the pinned `vadivam` package.
 * Outline icons keep their Vadivam name (`heart`); solid ones, used only for
 * selected and on states, add `-solid` (`heart-solid`). After adding a name
 * below or updating `vadivam`, run:
 *   bun --no-env-file run apps/apple/scripts/vadivam-symbols.ts --write
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { renderSymbolCatalog } from "../../../scripts/repo/vadivam-symbols";

const OUTLINE = [
  "archive",
  "archive-arrow-up",
  "arrow-up-right",
  "banknote",
  "aperture",
  "calendar",
  "camera",
  "check",
  "chevron-right",
  "circle",
  "circle-arrow-down",
  "circle-arrow-up",
  "circle-check",
  "circle-ellipsis",
  "circle-exclamation-point",
  "circle-minus",
  "circle-plus",
  "circle-x",
  "combine",
  "compass",
  "copy",
  "download",
  "ellipsis",
  "eye-off",
  "file",
  "file-down",
  "file-search",
  "file-text",
  "file-up",
  "folder",
  "folder-plus",
  "folder-search",
  "globe",
  "hash",
  "heart",
  "heart-off",
  "highlighter",
  "house",
  "images",
  "image",
  "inbox",
  "layers",
  "layout-grid",
  "link",
  "list-filter",
  "message-square-text",
  "mic",
  "minimize-2",
  "palette",
  "panel-right",
  "paperclip",
  "pause",
  "pencil",
  "pin",
  "pin-off",
  "pipette",
  "play",
  "plus",
  "puzzle",
  "quote",
  "refresh-cw",
  "rotate-ccw",
  "scan-text",
  "search",
  "settings",
  "share",
  "shuffle",
  "sparkles",
  "split",
  "square",
  "square-pen",
  "tag",
  "text-align-start",
  "text-quote",
  "thumbs-up",
  "trash",
  "triangle-exclamation-point",
  "user",
  "video",
  "volume-2",
  "wifi-off",
  "x",
  "zoom-in",
  "zoom-out",
];

const SOLID = [
  "circle",
  "circle-check",
  "circle-ellipsis",
  "folder",
  "heart",
  "house",
  "circle-plus",
  "settings",
  "square-check",
];

export const CATALOG_PATH = resolve(
  import.meta.dir,
  "../Shared/Vadivam.xcassets"
);

/** Every file the catalog holds, by path relative to it. */
export const renderCatalog = () => renderSymbolCatalog(OUTLINE, SOLID);

if (import.meta.main) {
  const files = renderCatalog();
  if (process.argv.includes("--write")) {
    rmSync(CATALOG_PATH, { recursive: true, force: true });
    for (const [path, contents] of files) {
      mkdirSync(dirname(join(CATALOG_PATH, path)), { recursive: true });
      writeFileSync(join(CATALOG_PATH, path), contents);
    }
    console.log(`Wrote ${files.size} files to ${CATALOG_PATH}`);
  } else {
    console.log(
      [...files.keys()].filter((path) => path.endsWith(".svg")).join("\n")
    );
  }
}
