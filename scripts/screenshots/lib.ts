import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, type LaunchOptions } from "playwright-core";

/** Helpers both targets share: the repository and the browser. */

export const ROOT = path.resolve(import.meta.dir, "../..");

/** The meadow wallpaper behind every store and docs image. */
export const WALLPAPER = path.join(import.meta.dir, "wallpaper.jpg");

/** The showcase library's files (scripts/seed/cards.ts). */
export const SEED_DIR = path.join(ROOT, "scripts/seed/files");

const MAC_CHROME =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** Chromium: `CHROME_PATH`, else Google Chrome on a Mac, else Playwright's. */
export const launchBrowser = (options: LaunchOptions = {}) =>
  chromium.launch({
    headless: true,
    executablePath:
      process.env.CHROME_PATH ??
      (existsSync(MAC_CHROME) ? MAC_CHROME : undefined),
    ...options,
  });
