import { useTranslations } from "@teak/i18n/react";
import { useDialogReturnFocus } from "@/hooks/useReturnFocus";
import { Confirmation } from "./Confirmation";
import { EffectView } from "./EffectView";

interface ConfirmDialogProps {
  cancelLabel?: string;
  confirmLabel: string;
  description: string;
  onConfirm: () => void;
  onOpenChange: (open: boolean) => void;
  open: boolean;
  title: string;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  onConfirm,
}: ConfirmDialogProps) {
  const tc = useTranslations("common");
  const restore = useDialogReturnFocus(open);
  return (
    <EffectView
      component={Confirmation}
      onEmit={(answer) => {
        if (answer._tag === "Closed") {
          restore();
          return;
        }
        onOpenChange(false);
        if (answer._tag === "Confirm") {
          onConfirm();
        }
      }}
      props={{
        open,
        title,
        description,
        confirmLabel,
        cancelLabel: cancelLabel ?? tc("cancel"),
      }}
    />
  );
}
