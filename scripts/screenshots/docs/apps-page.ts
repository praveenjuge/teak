import path from "node:path";
import { Console, Effect, FileSystem } from "effect";
import { runScript } from "../../lib/runtime.ts";
import {
  failed,
  launchBrowser,
  ROOT,
  scopedPage,
  screenshotScript,
} from "../lib.ts";
import { toWebp } from "./render.ts";
import { DOCS_IMAGES } from "./shots.ts";

/**
 * Cuts the pictures on teakvault.com/apps out of the store captures and docs
 * images, so retake those first. Pass names to make only those.
 */

export const APPS_PAGE = "apps/docs/public/apps-page";

interface Cut {
  /** Left, top, width and height in the source, to drop its backdrop. */
  crop?: [number, number, number, number];
  from: string;
  name: string;
  width: number;
}

// Just inside the window that render.ts draws.
const WINDOW: Cut["crop"] = [112, 71, 1376, 856];

export const CUTS: Cut[] = [
  {
    name: "mac",
    from: "apps/apple/store/source/mac/01-library.png",
    width: 1560,
  },
  {
    name: "quick-capture",
    from: "apps/apple/store/source/mac/05-capture-panel.png",
    width: 700,
  },
  {
    name: "iphone",
    from: "apps/apple/store/source/iphone/05-share.png",
    width: 480,
  },
  {
    name: "android",
    from: "apps/android/store/source/01-library.png",
    width: 480,
  },
  {
    name: "extension",
    from: `${DOCS_IMAGES}/extension.webp`,
    crop: WINDOW,
    width: 1376,
  },
  {
    name: "raycast",
    from: "apps/raycast/metadata/teak-raycast-1.png",
    crop: [252, 200, 1496, 946],
    width: 960,
  },
  {
    name: "assistant",
    from: `${DOCS_IMAGES}/mcp.webp`,
    crop: WINDOW,
    width: 960,
  },
  {
    // Without the title bar, so the terminal fills its tile.
    name: "command-line",
    from: `${DOCS_IMAGES}/cli.webp`,
    crop: [112, 125, 1376, 802],
    width: 1376,
  },
];

const cut = Effect.fn("cutAppsPagePictures")(function* (wanted: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const unknown = wanted.filter(
    (name) => !CUTS.some((picture) => picture.name === name)
  );
  if (unknown.length) {
    return yield* failed(`Unknown pictures: ${unknown.join(", ")}`);
  }
  const browser = yield* launchBrowser();
  const page = yield* scopedPage(browser);
  yield* fs.makeDirectory(path.join(ROOT, APPS_PAGE), { recursive: true });
  for (const { crop, from, name, width } of CUTS) {
    if (wanted.length && !wanted.includes(name)) {
      continue;
    }
    const webp = yield* toWebp(
      page,
      yield* fs.readFile(path.join(ROOT, from)),
      {
        crop,
        width,
      }
    );
    yield* fs.writeFile(path.join(ROOT, APPS_PAGE, `${name}.webp`), webp);
    yield* Console.log(`cut ${name} (${Math.round(webp.length / 1024)} KB)`);
  }
}, Effect.scoped);

if (import.meta.main) {
  runScript(screenshotScript(cut(process.argv.slice(2))));
}
