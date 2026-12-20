import { createFileRoute } from "@tanstack/react-router";
import { decodeFolderSegment } from "@/lib/folders";
import { loadStreamedPageQueries } from "@/lib/pageQueries";
import { titleHead } from "@/lib/pageTitle";
import { LibraryScreen } from "@/screens/LibraryScreen";
import { StreamedLibraryPage } from "@/screens/StreamedLibraryPage";

export const Route = createFileRoute("/_app/f/$folderId")({
  loader: loadStreamedPageQueries,
  head: titleHead((t) => t("screens.cards.folderTitle")),
  component: FolderPage,
});

function FolderPage() {
  const folderId = decodeFolderSegment(Route.useParams().folderId);
  return (
    <StreamedLibraryPage load={Route.useLoaderData()}>
      <LibraryScreen folderId={folderId} key={folderId} />
    </StreamedLibraryPage>
  );
}
