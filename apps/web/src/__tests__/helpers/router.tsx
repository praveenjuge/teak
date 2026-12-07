import {
  type AnyRouter,
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { validateAppSearch } from "@/lib/appSearch";
import { parseSearch, stringifySearch } from "@/lib/routerSearch";

/**
 * A real TanStack router without the app's routes, for components that read
 * the location, render links or navigate. It starts at `url` in memory, or,
 * with `browser`, follows the window's URL and history. Search params read
 * and write as in the app.
 */
export function testRouter(url = "/", { browser = false } = {}) {
  return createRouter({
    routeTree: createRootRoute(),
    history: browser
      ? createBrowserHistory()
      : createMemoryHistory({ initialEntries: [url] }),
    parseSearch,
    stringifySearch,
  });
}

/**
 * `testRouter` with the signed-in layout (`/_app`) and its typed search, for
 * hooks that read it. Every path is a page under it. Load it before reading.
 */
export function appTestRouter({ browser = false } = {}) {
  const root = createRootRoute();
  const app = createRoute({
    getParentRoute: () => root,
    id: "_app",
    validateSearch: validateAppSearch,
  });
  const page = createRoute({ getParentRoute: () => app, path: "$" });
  return createRouter({
    routeTree: root.addChildren([app.addChildren([page])]),
    history: browser ? createBrowserHistory() : createMemoryHistory(),
    parseSearch,
    stringifySearch,
  });
}

/** Renders `children` inside `router`, or a fresh one at `/`. */
export function TestRouter({
  children,
  router,
}: {
  children: ReactNode;
  router?: AnyRouter;
}) {
  const [fallback] = useState(testRouter);
  return (
    <RouterContextProvider router={router ?? fallback}>
      {children}
    </RouterContextProvider>
  );
}
