import { createFileRoute } from "@tanstack/react-router";
import { decodeFolderSegment } from "@/lib/folders";
import { titleHead } from "@/lib/pageTitle";
import { prewarmPageLoader } from "@/lib/routePrefetch";
import { LibraryScreen } from "@/screens/LibraryScreen";

export const Route = createFileRoute("/_app/f/$folderId")({
  loader: prewarmPageLoader,
  head: titleHead((t) => t("screens.cards.folderTitle")),
  component: FolderPage,
});

function FolderPage() {
  const folderId = decodeFolderSegment(Route.useParams().folderId);
  return <LibraryScreen folderId={folderId} key={folderId} />;
}
