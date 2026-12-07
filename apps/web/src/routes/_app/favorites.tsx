import { createFileRoute } from "@tanstack/react-router";
import { loadPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";
import { LibraryScreen } from "@/screens/LibraryScreen";

export const Route = createFileRoute("/_app/favorites")({
  loader: loadPageQueries,
  head: titleHead((t) => t("lib.libraryViews.labels.favorites")),
  component: () => <LibraryScreen view="favorites" />,
});
