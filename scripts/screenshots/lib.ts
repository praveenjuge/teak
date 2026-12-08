import { existsSync } from "node:fs";
import path from "node:path";
import { chromium, type LaunchOptions } from "playwright-core";

/** Helpers both targets share: the repository, the CLI, the browser. */

export const ROOT = path.resolve(import.meta.dir, "../..");

/** The meadow wallpaper behind every store and docs image. */
export const WALLPAPER = path.join(import.meta.dir, "wallpaper.jpg");

/** The showcase library's files (`showcase.ts`). */
export const SEED_DIR = path.join(import.meta.dir, "seed");

const CLI = path.join(ROOT, "apps/cli/dist/index.js");

export const requireCli = () => {
  if (!existsSync(CLI)) {
    throw new Error("Build the CLI first: bun run build:cli");
  }
};

/** Runs the Teak CLI with `--json` (TEAK_API_KEY and TEAK_API_URL apply). */
export const teak = async (args: string[]): Promise<unknown> => {
  const proc = Bun.spawn(["bun", CLI, "--json", ...args], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) {
    throw new Error(`teak ${args[0]} failed: ${err.trim() || out.trim()}`);
  }
  return out.trim() ? JSON.parse(out) : null;
};

export interface CardSummary {
  article?: { wordCount: number } | null;
  content?: string | null;
  id: string;
  metadataTitle?: string | null;
  type: string;
  url?: string | null;
}

/** The library newest first, page by page, until `done` says to stop. */
export const listCards = async (
  done: (cards: CardSummary[]) => boolean = () => false
): Promise<CardSummary[]> => {
  const cards: CardSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = (await teak([
      "ls",
      "--limit",
      "100",
      ...(cursor ? ["--next", cursor] : []),
    ])) as {
      items: CardSummary[];
      pageInfo: { hasMore: boolean; nextCursor?: string };
    };
    cards.push(...page.items);
    cursor = page.pageInfo.hasMore ? page.pageInfo.nextCursor : undefined;
  } while (cursor && !done(cards));
  return cards;
};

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
