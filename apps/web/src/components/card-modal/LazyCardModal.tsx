import { Effect } from "effect";
import { useId } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { useDialogReturnFocus } from "@/hooks/useReturnFocus";
import { onDemand } from "../../lib/lazyWithPreload";
import type { ConnectedCardModalProps } from "./ConnectedCardModal";
import { cardModalFrameClass } from "./cardModalFrame";
import { OpeningCardDialog } from "./OpeningCardDialog";

export const LazyConnectedCardModal = onDemand(
  Effect.map(
    Effect.tryPromise(() => import("./ConnectedCardModal")),
    (module) => module.ConnectedCardModal
  ),
  (props: ConnectedCardModalProps) => (
    <CardModalLoading
      card={props.card}
      onCancel={props.onCancel}
      open={props.open}
    />
  )
);

export const preloadCardModal = LazyConnectedCardModal.preload;

function CardModalLoading({
  card,
  onCancel,
  open,
}: {
  card?: { content?: string; type?: string } | null;
  onCancel?: () => void;
  open: boolean;
}) {
  const id = useId();
  const returnFocus = useDialogReturnFocus(open);
  return (
    <EffectView
      component={OpeningCardDialog}
      onEmit={(event) => {
        if (event._tag === "Closed") {
          returnFocus();
        } else {
          onCancel?.();
        }
      }}
      props={{ class: cardModalFrameClass(card), id, open }}
    />
  );
}
