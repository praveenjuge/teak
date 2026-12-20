import { createRequire } from "node:module";
import path from "node:path";
import { Effect } from "effect";
import { loadEnv } from "vite";
import packageJson from "../package.json" with { type: "json" };
import { resolvePostHogToken } from "../src/lib/analyticsGate";
import { resolveCommitSha } from "./build-env";

const appRoot = path.resolve(import.meta.dirname, "..");
// The Cloudflare plugin's Build Output: the browser files are its assets.
const clientDir = path.join(
  appRoot,
  ".cloudflare/output/v1/workers/default/assets"
);

const removeSourceMaps = (directory: string) =>
  Effect.gen(function* () {
    const maps = yield* Effect.tryPromise(() =>
      Array.fromAsync(
        new Bun.Glob("**/*.map").scan({ cwd: directory, dot: true })
      )
    ).pipe(Effect.orElseSucceed((): string[] => []));
    yield* Effect.forEach(
      maps,
      (map) =>
        Effect.tryPromise(() => Bun.file(path.join(directory, map)).delete()),
      { concurrency: 8, discard: true }
    );
    return maps.length;
  });

/**
 * After `vite build`: tags each browser chunk with a PostHog chunk ID,
 * uploads the browser source maps under this release, then deletes them so
 * source is never served. The Worker's own maps stay: `cf deploy` uploads them
 * to Cloudflare for Workers Issues, and they are never served. It runs only
 * for builds that report
 * to PostHog with CLI credentials (vite.config.ts writes hidden maps then).
 * Uploading is best effort; a PostHog outage must never fail a deploy.
 */
const main = Effect.gen(function* () {
  const env = { ...loadEnv("production", appRoot, ""), ...process.env };
  const reports = resolvePostHogToken({
    analyticsEnabled: env.TEAK_ANALYTICS_ENABLED,
    // Read from the environment, not a hard-coded token.
    // nosemgrep: codacy.yaml.security.hard-coded-tokens
    token: env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN,
  });
  if (
    !(
      reports &&
      env.POSTHOG_CLI_API_KEY?.trim() &&
      env.POSTHOG_CLI_PROJECT_ID?.trim()
    )
  ) {
    return;
  }
  const sha = resolveCommitSha(env);
  const release = [
    "--release-name",
    "teak-web",
    "--release-version",
    sha ? `${packageJson.version}+${sha.slice(0, 12)}` : packageJson.version,
  ];
  const upload = Effect.gen(function* () {
    const cli = yield* Effect.try(() =>
      createRequire(import.meta.url).resolve("@posthog/cli/run-posthog-cli.js")
    );
    const posthog = (args: string[]) =>
      Effect.tryPromise(() =>
        Bun.$`${process.execPath} ${cli} sourcemap ${args}`
          .env(process.env)
          .quiet()
      );
    yield* posthog(["inject", "--directory", clientDir, ...release]);
    yield* posthog(["upload", "--directory", clientDir, ...release]);
    console.info("[posthog] Uploaded browser source maps");
  });
  yield* upload.pipe(
    Effect.catch(({ cause: error }) =>
      Effect.sync(() => {
        const detail =
          error && typeof error === "object" && "stderr" in error
            ? String(error.stderr).slice(-2000)
            : String(error);
        console.warn(
          `[posthog] Source map upload failed; continuing.\n${detail}`
        );
      })
    ),
    Effect.ensuring(
      removeSourceMaps(clientDir).pipe(
        Effect.tap((removed) =>
          Effect.sync(() =>
            console.info(`[posthog] Removed ${removed} source maps`)
          )
        ),
        Effect.orDie
      )
    )
  );
});
await Effect.runPromise(main);
