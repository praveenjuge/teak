import { createPortal } from "react-dom";
import { EffectView } from "@/components/ui/EffectView";
import { TipPopup, type TipProps } from "./TipPopup";

export function ShortcutTip({
  onClose,
  ...props
}: typeof TipProps.Type & { onClose: () => void }) {
  return createPortal(
    <EffectView component={TipPopup} onEmit={onClose} props={props} />,
    document.body
  );
}
