import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { WebConnectOptions } from "@e2e-dev/web";
import { Data, Effect } from "effect";

/**
 * In a cloud session, against the dev stack, e2e attaches over CDP to a
 * Chromium this module starts instead of launching its own, so agents can
 * attach to the same browser too: the "Upload files" button and the Settings
 * import create or hide their file inputs where e2e's `upload` tool can't
 * reach them, and a script drives the file chooser through this browser's
 * DevTools port (`DevToolsActivePort` in its `/tmp/teak-cloud-chromium-`
 * profile, `development.mdx`, "Cloud sessions in detail"). It runs the image's Chromium, which is always there:
 * MCP servers start before the SessionStart hook, so e2e's own browsers may
 * not be linked in yet. The E2E stack is all on localhost and never needs
 * this.
 */

class ChromiumLaunchFailed extends Data.TaggedError("ChromiumLaunchFailed")<{
  message: string;
  cause?: unknown;
}> {}
let running: Promise<string> | undefined;

const KILL_CHROMIUM_ON_STDIN_EOF = `
const [executable, ...args] = process.argv.slice(1);
const browser = require("node:child_process").spawn(executable, args, {
  stdio: ["ignore", "ignore", "inherit"],
});
process.stdin.on("end", () => browser.kill()).resume();
browser.on("exit", (code) => process.exit(code ?? 1));
`;

export interface ChromiumLaunch {
  /** Flags beside the ones every launch gets (headless, a fresh profile, a CDP port). */
  args?: readonly string[];
  executablePath: string;
  /** Writes into the fresh profile before Chromium starts. */
  prepareProfile?: (profile: string) => void;
  /** Names the profile directory in the system temp directory. */
  profilePrefix?: string;
  signal: AbortSignal;
}

export interface LaunchedChromium {
  endpoint: string;
  /** Stops Chromium; its profile is deleted once it exits. */
  stop: () => void;
}

/**
 * Starts a headless Chromium on a fresh profile and answers its CDP endpoint.
 * A watchdog stops it when this process exits, so no browser outlives a run.
 */
export const launchChromium = ({
  args = [],
  executablePath,
  prepareProfile,
  profilePrefix = "teak-e2e-chromium-",
  signal,
}: ChromiumLaunch) =>
  Effect.callback<LaunchedChromium, ChromiumLaunchFailed>((resume) => {
    if (signal.aborted) {
      resume(
        Effect.fail(
          new ChromiumLaunchFailed({ message: "Chromium launch aborted" })
        )
      );
      return;
    }
    const profile = mkdtempSync(join(tmpdir(), profilePrefix));
    prepareProfile?.(profile);
    const browser = spawn(
      process.execPath,
      [
        "--eval",
        KILL_CHROMIUM_ON_STDIN_EOF,
        executablePath,
        "--headless=new",
        // As Playwright launches it: cloud sessions run as root.
        "--no-sandbox",
        "--remote-debugging-port=0",
        `--user-data-dir=${profile}`,
        "--no-first-run",
        "--no-default-browser-check",
        ...args,
        "about:blank",
      ],
      { stdio: ["pipe", "ignore", "pipe"] }
    );
    const stop = () => browser.stdin?.end();
    let output = "";
    const abandon = () => fail(new Error("Chromium launch aborted"));
    const fail = (error: Error) => {
      signal.removeEventListener("abort", abandon);
      stop();
      resume(
        Effect.fail(
          new ChromiumLaunchFailed({ message: error.message, cause: error })
        )
      );
    };
    signal.addEventListener("abort", abandon, { once: true });
    browser.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const endpoint = output.match(/DevTools listening on (ws:\/\/\S+)/)?.[1];
      if (endpoint) {
        signal.removeEventListener("abort", abandon);
        resume(Effect.succeed({ endpoint, stop }));
      }
    });
    // A watchdog that never started may emit no exit.
    browser.once("error", (error) => {
      fail(error);
      rmSync(profile, { force: true, recursive: true });
    });
    browser.once("exit", (code) => {
      signal.removeEventListener("abort", abandon);
      rmSync(profile, { force: true, recursive: true });
      resume(
        Effect.fail(
          new ChromiumLaunchFailed({
            message: `${executablePath} exited with ${code}:\n${output}`,
          })
        )
      );
    });
    return Effect.sync(() => {
      signal.removeEventListener("abort", abandon);
      stop();
    });
  });

const IMAGE_BROWSERS = "/opt/pw-browsers";

export const cloudChromiumPath = (): string | undefined => {
  if (
    process.env.CLAUDE_CODE_REMOTE !== "true" ||
    !existsSync(IMAGE_BROWSERS)
  ) {
    return;
  }
  return readdirSync(IMAGE_BROWSERS)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(a.slice(9)) - Number(b.slice(9)))
    .flatMap((name) =>
      // Chrome for Testing builds name the directory chrome-linux64.
      ["chrome-linux64", "chrome-linux"].map((dir) =>
        join(IMAGE_BROWSERS, name, dir, "chrome")
      )
    )
    .filter((path) => existsSync(path))
    .at(-1);
};

export const cloudChromiumConnect = (
  executablePath: string
): WebConnectOptions => ({
  cdpEndpoint: (signal) => {
    if (!running) {
      const launching = Effect.runPromise(
        launchChromium({
          executablePath,
          profilePrefix: "teak-cloud-chromium-",
          signal,
        }).pipe(Effect.map(({ endpoint }) => endpoint))
      );
      running = launching;
      // A failed launch is forgotten, so the next attempt starts another.
      launching.catch(() => {
        if (running === launching) {
          running = undefined;
        }
      });
    }
    return running;
  },
});
