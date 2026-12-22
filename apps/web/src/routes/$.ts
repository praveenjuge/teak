import { createFileRoute, redirect } from "@tanstack/react-router";
import { appReturnPath } from "@/lib/authUrls";

// The Worker answers every address that isn't a page (server/workerRoutes.ts),
// so a link to one, or to /sign-in, leaves the app as a page load.
export const Route = createFileRoute("/$")({
  beforeLoad: ({ location }) => {
    throw redirect({
      href: appReturnPath(location.href),
      reloadDocument: true,
    });
  },
});
