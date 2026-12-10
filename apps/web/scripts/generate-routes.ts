/**
 * Writes the git-ignored `src/routeTree.gen.ts` from `src/routes`, the same
 * file the TanStack Start Vite plugin writes on `vite dev` and `vite build`,
 * so `tsc` and `bun test` find it without a Vite run first. The footer is
 * Start's (`@tanstack/start-plugin-core`, route-tree-footer), for this app's
 * `router.tsx` and `start.ts`.
 */
import { Generator, getConfig } from "@tanstack/router-generator";

const root = import.meta.dirname.replace(/\/scripts$/, "");

const config = getConfig(
  {
    generatedRouteTree: "./src/routeTree.gen.ts",
    routeTreeFileFooter: [
      `import type { getRouter } from './router.tsx'
import type { startInstance } from './start.ts'
declare module '@tanstack/react-start' {
  interface Register {
    ssr: true
    router: Awaited<ReturnType<typeof getRouter>>
    config: Awaited<ReturnType<typeof startInstance.getOptions>>
  }
}`,
    ],
    routesDirectory: "./src/routes",
    target: "react",
  },
  root
);

await new Generator({ config, root }).run();
