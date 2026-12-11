import path from "node:path";
import { Data, Effect, FileSystem, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import {
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  chromium,
  type LaunchOptions,
  type Page,
} from "playwright-core";
import { ScriptFailure } from "../lib/runtime.ts";

/** Helpers both targets share: the repository, the browser and commands. */

export const ROOT = path.resolve(import.meta.dir, "../..");

/** The meadow wallpaper behind every store and docs image. */
export const WALLPAPER = path.join(import.meta.dir, "wallpaper.jpg");

/** The showcase library's files (scripts/seed/cards.ts). */
export const SEED_DIR = path.join(ROOT, "scripts/seed/files");

const MAC_CHROME =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** A capture or render step that failed; `message` says which and why. */
export class ScreenshotFailed extends Data.TaggedError("ScreenshotFailed")<{
  readonly message: string;
}> {}

export const failed = (message: string) => new ScreenshotFailed({ message });

/** A screenshot step's main: a ScreenshotFailed prints its message alone. */
export const screenshotScript = <A, E, R>(program: Effect.Effect<A, E, R>) =>
  program.pipe(
    Effect.catchIf(
      (error): error is Extract<E, ScreenshotFailed> =>
        error instanceof ScreenshotFailed,
      (error) => Effect.fail(new ScriptFailure({ message: error.message }))
    )
  );

/**
 * Runs Playwright (or other Promise) work; what it throws becomes a
 * ScreenshotFailed naming `label`.
 */
export const promised = <A>(label: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (error) =>
      failed(`${label}: ${error instanceof Error ? error.message : error}`),
  });

/**
 * Chromium for the scope: `CHROME_PATH`, else Google Chrome on a Mac, else
 * Playwright's. Closed when the scope closes.
 */
export const launchBrowser = Effect.fnUntraced(function* (
  options: LaunchOptions = {}
) {
  const fs = yield* FileSystem.FileSystem;
  const executablePath =
    process.env.CHROME_PATH ??
    ((yield* fs.exists(MAC_CHROME)) ? MAC_CHROME : undefined);
  return yield* Effect.acquireRelease(
    promised("launching Chromium", () =>
      chromium.launch({ headless: true, executablePath, ...options })
    ),
    (browser) => Effect.promise(() => browser.close())
  );
});

/** A page for the scope, closed when it closes. */
export const scopedPage = (
  owner: Browser | BrowserContext,
  options?: BrowserContextOptions
) =>
  Effect.acquireRelease(
    promised("opening a page", () =>
      "newContext" in owner ? owner.newPage(options) : owner.newPage()
    ),
    (page: Page) => Effect.promise(() => page.close())
  );

const concat = (chunks: readonly Uint8Array[]) => {
  const out = new Uint8Array(chunks.reduce((sum, c) => sum + c.length, 0));
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
};

/**
 * Runs `command` to completion and answers its stdout bytes (a PNG from
 * `adb screencap`, JSON from `xcrun` or `asc`); fails with its stderr.
 */
export const exec = (
  command: readonly string[],
  options: { cwd?: string } = {}
) =>
  run(command, options).pipe(
    Effect.mapError((error) =>
      error._tag === "ScreenshotFailed"
        ? error
        : failed(`${command[0]} couldn't run: ${error.message}`)
    )
  );

const run = Effect.fnUntraced(function* (
  command: readonly string[],
  options: { cwd?: string }
) {
  const [file = "", ...args] = command;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const handle = yield* spawner.spawn(
    ChildProcess.make(file, args, { cwd: options.cwd })
  );
  const [stdout, stderr, code] = yield* Effect.all(
    [
      Stream.runCollect(handle.stdout).pipe(Effect.map(concat)),
      Stream.mkString(Stream.decodeText(handle.stderr)),
      handle.exitCode,
    ],
    { concurrency: "unbounded" }
  );
  if (code !== 0) {
    return yield* failed(
      `${command.slice(0, 3).join(" ")} failed:\n${stderr.trim() || new TextDecoder().decode(stdout)}`
    );
  }
  return stdout;
}, Effect.scoped);

/** `exec`, answering stdout as text. */
export const execText = (
  command: readonly string[],
  options?: { cwd?: string }
) =>
  Effect.map(exec(command, options), (bytes) =>
    new TextDecoder().decode(bytes)
  );
