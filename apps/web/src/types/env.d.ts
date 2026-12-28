// Vite sets NODE_ENV for both the browser and the Worker; lib/public-env.ts
// relies on this narrow type.
// eslint-disable-next-line @typescript-eslint/no-namespace -- @types/node declares ProcessEnv in the NodeJS namespace, so augmenting it needs one
declare namespace NodeJS {
  interface ProcessEnv {
    readonly NODE_ENV?: "development" | "production" | "test";
  }
}

// The public values Vite inlines (vite.config.ts; APP_BUILD_VALUES in
// scripts/env/build-values.ts). Unset ones are undefined.
interface ImportMetaEnv {
  readonly VITE_PUBLIC_API_URL?: string;
  readonly VITE_PUBLIC_APP_VERSION?: string;
  readonly VITE_PUBLIC_COMMIT_SHA?: string;
  readonly VITE_PUBLIC_DEVTOOLS_URL?: string;
  readonly VITE_PUBLIC_FILES_BASE?: string;
  readonly VITE_PUBLIC_POSTHOG_PROJECT_TOKEN?: string;
}

/** The browser's files, from `scripts/clientFilesPlugin.ts`. */
declare module "virtual:teak-client" {
  const build: import("../server/clientFiles").ClientBuild;
  export default build;
}
