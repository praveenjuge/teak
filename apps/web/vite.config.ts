import path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import babel from "@rolldown/plugin-babel";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import { APP_BASE_PATH } from "@teak/shared/webRoutes";
import react, { reactCompilerPreset } from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";
import packageJson from "./package.json" with { type: "json" };
import { resolveCommitSha } from "./scripts/build-env.ts";
import { installFilesPlugin } from "./scripts/installFilesPlugin.ts";
import { precompileMessagesPlugin } from "./scripts/precompileMessagesPlugin.ts";
import { sitePlugin } from "./scripts/sitePlugin.ts";
import { resolvePostHogToken } from "./src/lib/analyticsGate.ts";

// One copy of React: a second copy breaks hooks.
const singletons = ["react", "react-dom"] as const;

/**
 * `bun run dev` with TEAK_DEV_PUBLIC_URL (an https origin forwarding to this
 * port, such as an Amp orb portal): the browser reaches the whole local
 * stack on that one origin, so this server forwards the Core Worker's API
 * and files and the WorkOS emulator's sign-in to this machine. The API
 * answers on `localhost` and the files on `127.0.0.1`
 * (scripts/dev/local-stack/config.ts).
 */
const publicOriginServer = (env: Record<string, string | undefined>) => {
  const publicUrl = env.TEAK_DEV_PUBLIC_URL;
  const workerPort = env.TEAK_DEV_CORE_WORKER_PORT;
  const emulatorPort = env.TEAK_DEV_EMULATOR_PORT;
  if (!(publicUrl && workerPort && emulatorPort)) {
    return {};
  }
  const to = (target: string) => ({ target, changeOrigin: true });
  const api = to(`http://localhost:${workerPort}`);
  const files = to(`http://127.0.0.1:${workerPort}`);
  const emulator = to(`http://localhost:${emulatorPort}`);
  return {
    allowedHosts: [new URL(publicUrl).hostname],
    hmr: { clientPort: 443 },
    proxy: {
      "/api/": api,
      "/users": files,
      "/__images/": files,
      "/__image-source/": files,
      "/__upload": files,
      "/user_management/": emulator,
      "/sso/": emulator,
      "/oauth2/": emulator,
      "/_emulate/": emulator,
    },
  };
};

/**
 * The browser's first load as a few chunks instead of ~100 small ones:
 * fewer requests, and each compresses better. Only modules every page
 * loads (`$initial`) are grouped; lazy screens and dialogs keep their own
 * chunks. Libraries that change rarely get their own files, so a deploy
 * that changes only the app's code leaves them cached.
 */
const initialGroup = (name: string, test: RegExp, priority: number) => ({
  name,
  priority,
  tags: ["$initial" as const],
  test,
});

const codeSplitting = {
  groups: [
    // Effect's crypto, eventlog and JOSE code: Schema.js imports the crypto
    // modules at the top, so the `effect` group would claim them as
    // first-load modules and ship whatever the lazy offline journal uses
    // (~13 KB gz). They go to a lazy chunk instead, with the few lazy-only
    // modules they import (Cache, FiberMap...): left behind in the journal's
    // chunk, the two chunks would import each other and fail at load.
    // Not recursive, or the group would take all of Effect with it.
    {
      name: "effect-lazy",
      includeDependenciesRecursively: false,
      priority: 35,
      test: /node_modules[\\/]effect[\\/]dist[\\/]((crypto|eventlog|jose)[\\/]|(Cache|FiberHandle|FiberMap|Random|rpc[\\/]RpcMiddleware)\.js$)/,
    },
    initialGroup(
      "react",
      /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
      40
    ),
    initialGroup("effect", /node_modules[\\/](effect|@effect)[\\/]/, 30),
    initialGroup(
      "ui",
      /node_modules[\\/](@base-ui|@floating-ui|@dnd-kit|@formatjs|class-variance-authority|clsx|intl-messageformat|marked|tailwind-merge|use-intl|vadivam-react)[\\/]/,
      20
    ),
    initialGroup("app", /./, 10),
  ],
};

export default defineConfig(({ mode }) => {
  // The env files `bun run setup` writes, plus the build's own environment.
  const env = { ...loadEnv(mode, import.meta.dirname, ""), ...process.env };
  const posthogToken = resolvePostHogToken({
    analyticsEnabled: env.TEAK_ANALYTICS_ENABLED,
    // Read from the environment, not a hard-coded token.
    // nosemgrep: codacy.yaml.security.hard-coded-tokens
    token: env.VITE_PUBLIC_POSTHOG_PROJECT_TOKEN,
  });
  const uploadSourceMaps = Boolean(
    posthogToken &&
      env.POSTHOG_CLI_API_KEY?.trim() &&
      env.POSTHOG_CLI_PROJECT_ID?.trim()
  );
  // Vite inlines the VITE_PUBLIC_* values from the env files and the build's
  // environment by itself. These three are worked out here: the release, and
  // the PostHog token, which only an analytics-enabled build may ship.
  const computedValues = {
    VITE_PUBLIC_APP_VERSION: packageJson.version,
    VITE_PUBLIC_COMMIT_SHA: resolveCommitSha(env) ?? "",
    VITE_PUBLIC_POSTHOG_PROJECT_TOKEN: posthogToken ?? "",
  };
  return {
    server: {
      port: Number(env.PORT ?? 3000),
      strictPort: true,
      ...publicOriginServer(env),
    },
    define: Object.fromEntries(
      Object.entries(computedValues).map(([name, value]) => [
        `import.meta.env.${name}`,
        JSON.stringify(value),
      ])
    ),
    resolve: {
      alias: [
        { find: /^@\//, replacement: `${path.resolve("src")}/` },
        // Tiptap's drag handle imports Yjs for collaborative editing, which
        // Teak doesn't do: stand-ins keep ~30 KB gz out of the editor.
        {
          find: /^@tiptap\/y-tiptap$/,
          replacement: path.resolve("src/lib/editor-stubs/yTiptap.ts"),
        },
        {
          find: /^@tiptap\/extension-collaboration$/,
          replacement: path.resolve("src/lib/editor-stubs/collaboration.ts"),
        },
        // Messages are compiled as they're bundled (precompileMessagesPlugin),
        // so use-intl formats them without intl-messageformat.
        {
          find: /^use-intl\/format-message$/,
          replacement: "use-intl/format-message/format-only",
        },
      ],
      dedupe: [...singletons],
    },
    build: {
      // Hidden maps are uploaded to PostHog after the build, then deleted.
      sourcemap: uploadSourceMaps ? "hidden" : false,
      // The app lives at /app on teakvault.com (APP_BASE_PATH), beside the
      // site's own files, so its built files go under /app too. public/app
      // holds its icons and other fixed files for the same reason.
      assetsDir: `${APP_BASE_PATH.slice(1)}/assets`,
    },
    environments: {
      client: { build: { rolldownOptions: { output: { codeSplitting } } } },
      // `cf deploy` uploads the Worker's maps to Cloudflare, so Workers
      // Issues shows source lines. Minified, the Worker uploads and starts
      // faster; the maps keep its stack traces readable.
      ssr: { build: { minify: true, sourcemap: true } },
    },
    plugins: [
      precompileMessagesPlugin(),
      installFilesPlugin(),
      sitePlugin(mode),
      // Env types come from cloudflare.config.ts itself
      // (src/types/cloudflare-workers.d.ts), so no generated file.
      cloudflare({
        viteEnvironment: { name: "ssr" },
        types: { generate: false },
      }),
      tailwindcss(),
      tanstackStart({
        importProtection: { behavior: "error" },
        router: { basepath: APP_BASE_PATH },
      }),
      react(),
      babel({ presets: [reactCompilerPreset()] }),
    ],
  };
});
