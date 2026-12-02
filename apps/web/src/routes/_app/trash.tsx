import { createFileRoute } from "@tanstack/react-router";
import { titleHead } from "@/lib/pageTitle";
import { prewarmPageLoader } from "@/lib/routePrefetch";
import { LibraryScreen } from "@/screens/LibraryScreen";

export const Route = createFileRoute("/_app/trash")({
  loader: prewarmPageLoader,
  head: titleHead((t) => t("lib.libraryViews.labels.trash")),
  component: () => <LibraryScreen view="trash" />,
});
