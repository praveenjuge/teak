import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { WebConnectOptions } from "@e2e-dev/web";
import { runCommand } from "@teak/scripts/dev/proc";
import { Data, Effect, FileSystem } from "effect";
import { type BrowserContext, chromium } from "playwright-core";
import { type LaunchedChromium, launchChromium } from "./cloud-chromium.ts";

const EXTENSION_ROOT = fileURLToPath(
  new URL("../../../../apps/extension/", import.meta.url)
);
const BUILD_DIR = join(EXTENSION_ROOT, ".output/chrome-mv3-dev");
const STAMP = join(BUILD_DIR, "teak-e2e-api-origin.txt");

/** The id `key` in `apps/extension/wxt.config.ts` pins. */
export const EXTENSION_ID = "negnmfifahnnagnbnfppmlgfajngdpob";
export const extensionPage = (page: string) =>
  `chrome-extension://${EXTENSION_ID}/${page}`;

class ExtensionBuildFailed extends Data.TaggedError("ExtensionBuildFailed")<{
  message: string;
}> {}

/**
 * Builds the extension in development mode against a stack's API, as
 * `bun run dev extension` does. A development build accepts the stack's
 * plain-HTTP origin and keys its storage by it.
 */
export const buildExtension = Effect.fn("buildExtension")(function* (
  apiOrigin: string
) {
  const fs = yield* FileSystem.FileSystem;
  const build = yield* runCommand(
    ["bunx", "wxt", "build", "--mode", "development"],
    {
      cwd: EXTENSION_ROOT,
      env: { ...process.env, VITE_PUBLIC_API_URL: apiOrigin },
    }
  );
  if (build.exitCode !== 0) {
    return yield* new ExtensionBuildFailed({
      message: `The extension build failed:\n${build.stdout}${build.stderr}`,
    });
  }
  yield* fs.writeFileString(STAMP, apiOrigin);
}, Effect.scoped);

const builtFor = () =>
  existsSync(STAMP) ? readFileSync(STAMP, "utf8").trim() : undefined;

// The worker's current extension browser. Kept on globalThis because e2e
// loads the config and the specs as separate module instances.
interface ExtensionBrowserSlot {
  teakExtensionBrowser?: {
    cdp: Effect.Effect<BrowserContext>;
    endpoint: string;
  };
}
const slot = globalThis as ExtensionBrowserSlot;

// e2e only navigates to http(s) pages it opened itself, so opening the
// extension's pages and answering other sites go over a CDP connection of
// this module's own; e2e then reads and drives the pages as usual.
const connectContext = Effect.fn("connectContext")(function* (
  endpoint: string
) {
  const [context] = (yield* Effect.promise(() =>
    chromium.connectOverCDP(endpoint)
  )).contexts();
  if (!context) {
    throw new Error("The extension browser has no default context");
  }
  // A popup closes itself once a save lands; in a tab that would close the
  // page under test, so the extension's pages note the close instead.
  yield* Effect.promise(() =>
    context.addInitScript(() => {
      if (location.protocol === "chrome-extension:") {
        window.close = () => {
          document.documentElement.dataset.teakClosed = "true";
        };
      }
    })
  );
  return context;
});

const extensionContext = () => {
  const current = slot.teakExtensionBrowser;
  if (!current) {
    throw new Error("No extension browser is running in this worker");
  }

  return current.cdp;
};

/** Opens one of the extension's pages in the attempt's active tab. */
export const openExtensionPage = (page: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const [tab] = (yield* extensionContext()).pages();
      if (!tab) {
        throw new Error("The extension browser has no tab to open the page in");
      }
      yield* Effect.promise(() => tab.goto(extensionPage(page)));
    })
  );

/** Answers every tab's requests for `pattern` with a small HTML page. */
export const serveHtml = (pattern: RegExp, html: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const context = yield* extensionContext();
      yield* Effect.promise(() =>
        context.route(pattern, (route) =>
          route.fulfill({ body: html, contentType: "text/html" })
        )
      );
    })
  );

/**
 * Starts a fresh Chromium with the extension loaded for every attempt, and
 * attaches e2e to its default context, the only one extensions run in.
 */
export const extensionConnect = (apiOrigin: string): WebConnectOptions => {
  if (builtFor() !== apiOrigin) {
    throw new Error(
      `No extension build for ${apiOrigin}. Run \`bun run --cwd packages/tests e2e:extension-build\` with the E2E stack up, or run the whole suite with \`bun run --cwd packages/tests e2e\`.`
    );
  }
  let current: LaunchedChromium | undefined;
  return {
    cdpEndpoint: (signal) =>
      Effect.runPromise(
        Effect.gen(function* () {
          current?.stop();
          current = yield* launchChromium({
            args: [
              `--disable-extensions-except=${BUILD_DIR}`,
              `--load-extension=${BUILD_DIR}`,
              // Chrome 137 and later ignore --load-extension without this.
              "--disable-features=DisableLoadExtensionCommandLineSwitch",
            ],
            executablePath: chromium.executablePath(),
            signal,
          });
          slot.teakExtensionBrowser = {
            cdp: yield* Effect.cached(connectContext(current.endpoint)),
            endpoint: current.endpoint,
          };
          return current.endpoint;
        })
      ),
    reconnectEndpoint: () => {
      if (!current) {
        throw new Error("No extension browser to reconnect to");
      }
      return current.endpoint;
    },
  };
};
