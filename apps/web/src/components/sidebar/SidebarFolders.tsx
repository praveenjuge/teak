import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { useAppStore } from "@/lib/appStore";
import type { FolderSummary } from "@/lib/folders";
import { folderQueries, selectFolders } from "@/lib/queries/folders";
import { FolderNameDialog } from "../lazyDialogs";
import { FolderTree, FolderTreeSkeleton } from "./FolderTree";

export const SidebarFoldersSkeleton = () => (
  <EffectView component={FolderTreeSkeleton} props={{}} />
);

/** The sidebar's folders, with the router and the folder dialog they need. */
export function SidebarFolders({
  activeFolderId,
}: {
  activeFolderId: string | null;
}) {
  const router = useRouter();
  const store = useAppStore();
  const [dialog, setDialog] = useState<{
    focusQuery: boolean;
    folder: FolderSummary | null;
  } | null>(null);

  const openDialog = (id: string | null, focusQuery: boolean) => {
    const answer = store.getQueryData(folderQueries.list().queryKey);
    const folder =
      (answer && selectFolders(answer).find((item) => item.id === id)) ?? null;
    if (folder || id === null) {
      setDialog({ focusQuery, folder });
    }
  };

  return (
    <>
      <EffectView
        component={FolderTree}
        onEmit={(event) => {
          switch (event._tag) {
            case "Followed":
              router.navigate({ href: event.href });
              break;
            case "Approached":
              router.preloadRoute({ href: event.href, to: "." });
              break;
            default:
              openDialog(event.id, event.focusQuery);
          }
        }}
        props={{ activeFolderId }}
      />
      <FolderNameDialog
        focusQuery={dialog?.focusQuery}
        folder={dialog?.folder}
        onOpenChange={(open) => {
          if (!open) {
            setDialog(null);
          }
        }}
        open={dialog !== null}
      />
    </>
  );
}
