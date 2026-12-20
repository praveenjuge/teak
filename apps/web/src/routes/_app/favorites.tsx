import { createFileRoute } from "@tanstack/react-router";
import { loadStreamedPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";
import { LibraryScreen } from "@/screens/LibraryScreen";
import { StreamedLibraryPage } from "@/screens/StreamedLibraryPage";

export const Route = createFileRoute("/_app/favorites")({
  loader: loadStreamedPageQueries,
  head: titleHead((t) => t("lib.libraryViews.labels.favorites")),
  component: LibraryPage,
});

function LibraryPage() {
  return (
    <StreamedLibraryPage load={Route.useLoaderData()}>
      <LibraryScreen view="favorites" />
    </StreamedLibraryPage>
  );
}
