import { createFileRoute, Outlet } from "@tanstack/react-router";
import { AppLoadingShell } from "@/components/app-shell/AppLoadingShell";
import { AppShell } from "@/components/app-shell/AppShell";
import AuthenticatedAppProvider from "@/components/providers/AuthenticatedAppProvider";
import { validateAppSearch } from "@/lib/appSearch";
import { isPageLoad, loadAppSession } from "@/lib/appSession";

// The signed-in app with its sidebar. The session loads once per page load;
// `router.invalidate()` reloads it, as a language change does.
export const Route = createFileRoute("/_app")({
  validateSearch: validateAppSearch,
  loader: ({ location }) =>
    loadAppSession({
      data: { pageLoad: isPageLoad(), path: location.href },
    }),
  shouldReload: false,
  pendingComponent: AppLoadingShell,
  component: AppLayout,
});

function AppLayout() {
  const session = Route.useLoaderData();
  return (
    <AuthenticatedAppProvider session={session}>
      <AppShell {...session.sidebar}>
        <Outlet />
      </AppShell>
    </AuthenticatedAppProvider>
  );
}
