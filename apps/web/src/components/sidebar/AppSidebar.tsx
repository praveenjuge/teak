import { useState } from "react";
import { useAddCardControls } from "@/components/forms";
import { EffectView } from "@/components/ui/EffectView";
import { useAppStore } from "@/lib/appStore";
import type { FolderSummary } from "@/lib/folders";
import { folderQueries, selectFolders } from "@/lib/queries/folders";
import { FolderNameDialog } from "../lazyDialogs";
import { SidebarPanel } from "./SidebarPanel";

/** The sidebar while the app itself is loading. */
export const AppSidebarSkeleton = () => (
  <EffectView component={SidebarPanel} props={{ add: null }} />
);

/** The sidebar, with the folder dialog and New's actions, still React's. */
export function AppSidebar() {
  const store = useAppStore();
  const controls = useAddCardControls();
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
        component={SidebarPanel}
        onEmit={(event) => {
          if (event._tag === "PickedNew") {
            controls?.[event.value]?.();
          } else {
            openDialog(event.id, event.focusQuery);
          }
        }}
        props={{
          add: {
            canStartRecording: controls?.canStartRecording ?? false,
            isUploading: controls?.isUploading ?? false,
            newNote: controls?.newNote !== undefined,
          },
        }}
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
