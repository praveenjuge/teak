import { EffectView } from "@/components/ui/EffectView";
import type { FolderSummary } from "../../lib/folders";
import { FolderDialog } from "./FolderDialog";

interface FolderNameDialogProps {
  focusQuery?: boolean;
  folder?: FolderSummary | null;
  onOpenChange: (open: boolean) => void;
  onSaved?: (folder: { id: string; name: string }) => void;
  open: boolean;
  query?: string;
  queryNote?: string;
}

export function FolderNameDialog({
  focusQuery = false,
  folder = null,
  onOpenChange,
  onSaved,
  open,
  query,
  queryNote,
}: FolderNameDialogProps) {
  return (
    <EffectView
      component={FolderDialog}
      onEmit={(event) => {
        if (event._tag === "Close") {
          onOpenChange(false);
        } else {
          onSaved?.({ id: event.id, name: event.name });
        }
      }}
      props={{
        focusQuery,
        folder,
        open,
        query: query ?? null,
        queryNote: queryNote ?? null,
      }}
    />
  );
}
