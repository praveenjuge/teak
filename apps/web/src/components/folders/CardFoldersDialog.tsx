import { EffectView } from "@/components/ui/EffectView";
import { CardFolders } from "./CardFolders";

export function CardFoldersDialog({
  cardId,
  folderIds,
  open,
  onOpenChange,
}: {
  cardId: string | null;
  folderIds: readonly string[];
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  return open && cardId ? (
    <EffectView
      component={CardFolders}
      key={cardId}
      onEmit={() => onOpenChange(false)}
      props={{ cardId, folderIds }}
    />
  ) : null;
}
