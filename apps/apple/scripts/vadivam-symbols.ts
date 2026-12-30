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
  "image-down",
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

/** The icons the Share extension and the widgets draw too, in a catalog of their own so they carry no others. */
const SHARED = new Set([
  "camera",
  "check",
  "chevron-right",
  "circle-exclamation-point",
  "file",
  "file-text",
  "folder",
  "folder-solid",
  "hash",
  "heart",
  "heart-solid",
  "image",
  "images",
  "inbox",
  "link",
  "mic",
  "palette",
  "quote",
  "square-pen",
  "text-align-start",
  "text-quote",
  "video",
  "volume-2",
  "x",
]);

const directory = resolve(import.meta.dir, "../Shared");
export const APP_CATALOG = join(directory, "Vadivam.xcassets");
export const SHARED_CATALOG = join(directory, "VadivamShared.xcassets");

/** Every catalog's files, by the catalog's path. */
export const renderCatalogs = () => {
  const files = [...renderSymbolCatalog(OUTLINE, SOLID)];
  const isShared = (path: string) =>
    SHARED.has(dirname(path).replace(".symbolset", ""));
  const isIndex = (path: string) => dirname(path) === ".";
  return new Map([
    [
      APP_CATALOG,
      new Map(files.filter(([path]) => isIndex(path) || !isShared(path))),
    ],
    [
      SHARED_CATALOG,
      new Map(files.filter(([path]) => isIndex(path) || isShared(path))),
    ],
  ]);
};

if (import.meta.main) {
  const write = process.argv.includes("--write");
  for (const [catalog, files] of renderCatalogs()) {
    if (write) {
      rmSync(catalog, { recursive: true, force: true });
      for (const [path, contents] of files) {
        mkdirSync(dirname(join(catalog, path)), { recursive: true });
        writeFileSync(join(catalog, path), contents);
      }
      console.log(`Wrote ${files.size} files to ${catalog}`);
    } else {
      console.log(
        [...files.keys()].filter((path) => path.endsWith(".svg")).join("\n")
      );
    }
  }
}
