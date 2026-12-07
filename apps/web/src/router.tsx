import { createRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { setupRouterSsrQueryIntegration } from "@tanstack/react-router-ssr-query";
import { getGlobalStartContext } from "@tanstack/react-start";
import { PageErrorScreen } from "@/components/feedback/PageErrorScreen";
import { getQueryClient } from "@/lib/appQueryClient";
import { parseSearch, stringifySearch } from "@/lib/routerSearch";
import { routeTree } from "./routeTree.gen";

// A page that fails renders inside the app shell, so the sidebar still works.
function PageError({ error }: ErrorComponentProps) {
  return <PageErrorScreen boundary="app" error={error as Error} />;
}

export function getRouter() {
  // One cache for the page's life in the browser; one per request on the
  // server, so one person's answers never reach another's page.
  const queryClient = getQueryClient();
  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    defaultPreload: "intent",
    defaultErrorComponent: PageError,
    parseSearch,
    stringifySearch,
    // On the server, the CSP nonce server.ts made for this request; the
    // browser reads it back from the page.
    ssr: { nonce: getGlobalStartContext()?.nonce },
  });
  // What a page's loaders read on the server goes to the browser's cache
  // with the page, so its first render shows them. Only answers go: a read
  // that failed or hasn't answered yet runs again in the browser.
  setupRouterSsrQueryIntegration({
    router,
    queryClient,
    dehydrateOptions: {
      shouldDehydrateQuery: (query) => query.state.status === "success",
    },
  });
  return router;
}

declare module "@tanstack/react-router" {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}

declare module "@tanstack/react-start" {
  interface Register {
    // What server.ts hands Start with every request.
    server: { requestContext: { nonce: string } };
  }
}
