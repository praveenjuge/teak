import { createPortal } from "react-dom";
import { EffectView } from "@/components/ui/EffectView";
import { type ShortcutTipProps, ShortcutTipView } from "./shortcutTipView";

export function ShortcutTip({
  onClose,
  ...props
}: typeof ShortcutTipProps.Type & { onClose: () => void }) {
  return createPortal(
    <EffectView component={ShortcutTipView} onEmit={onClose} props={props} />,
    document.body
  );
}
