import { createFileRoute } from "@tanstack/react-router";
import { loadStreamedPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";
import { LibraryScreen } from "@/screens/LibraryScreen";
import { StreamedLibraryPage } from "@/screens/StreamedLibraryPage";

export const Route = createFileRoute("/_app/trash")({
  loader: loadStreamedPageQueries,
  head: titleHead((t) => t("lib.libraryViews.labels.trash")),
  component: LibraryPage,
});

function LibraryPage() {
  return (
    <StreamedLibraryPage load={Route.useLoaderData()}>
      <LibraryScreen view="trash" />
    </StreamedLibraryPage>
  );
}
