import { EffectView } from "@/components/ui/EffectView";
import { useDialogReturnFocus } from "@/hooks/useReturnFocus";
import { EditLink } from "./EditLink";

interface EditLinkDialogProps {
  card: { id: string; url: string } | null;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}

export function EditLinkDialog({
  card,
  onOpenChange,
  open,
}: EditLinkDialogProps) {
  const restore = useDialogReturnFocus(open);
  return card ? (
    <EffectView
      component={EditLink}
      key={card.id}
      onEmit={({ _tag }) => {
        if (_tag === "Closed") {
          restore();
        } else {
          onOpenChange(false);
        }
      }}
      props={{ cardId: card.id, open, url: card.url }}
    />
  ) : null;
}
