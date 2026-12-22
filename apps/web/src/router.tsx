import { createRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { getGlobalStartContext } from "@tanstack/react-start";
import { PageErrorScreen } from "@/components/feedback/PageErrorScreen";
import { getAppStore } from "@/lib/appQueryClient";
import { AppStoreProvider, type DehydratedEntry } from "@/lib/appStore";
import { routerAtom } from "@/lib/routerAtom";
import { parseSearch, stringifySearch } from "@/lib/routerSearch";
import { routeTree } from "./routeTree.gen";
import type { RequestSession } from "./server/requestSession";
import type { ServerTimings } from "./server/serverTiming";

function PageError({ error }: ErrorComponentProps) {
  return <PageErrorScreen boundary="app" error={error as Error} />;
}

export function getRouter() {
  // One store for the page's life in the browser; one per request on the
  // server, so one person's answers never reach another's page.
  const store = getAppStore();
  const router = createRouter({
    routeTree,
    context: { store },
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultPreloadDelay: 20,
    // The app store decides which page queries need a refresh.
    defaultPreloadStaleTime: 0,
    defaultErrorComponent: PageError,
    parseSearch,
    stringifySearch,
    // On the server, the CSP nonce server.ts made for this request; the
    // browser reads it back from the page.
    ssr: { nonce: getGlobalStartContext()?.nonce },
    // What a page's loaders read on the server goes to the browser's store
    // with the page, so its first render shows them. Only answers go: a read
    // that failed or hasn't answered yet runs again in the browser.
    // The entries are JSON, as `/v1` answered them.
    dehydrate: (() => ({ app: store.dehydrate() })) as never,
    hydrate: (dehydrated: { app: DehydratedEntry[] }) => {
      store.hydrate(dehydrated.app);
    },
    // biome-ignore lint/correctness/noComponentHookFactories: made once per router, which owns this store; Wrap sits outside the router's context, so it can't read the store from there
    Wrap: ({ children }) => (
      <AppStoreProvider store={store}>{children}</AppStoreProvider>
    ),
  });
  store.registry.set(routerAtom, router);
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}

declare module "@tanstack/react-start" {
  interface Register {
    server: {
      requestContext: {
        nonce: string;
        session?: RequestSession;
        timings?: ServerTimings;
      };
    };
  }
}
