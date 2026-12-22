import { Effect, Schedule } from "effect";
import { useId } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { useRetainedWhileClosing } from "@/hooks/useRetainedWhileClosing";
import { useDialogReturnFocus } from "@/hooks/useReturnFocus";
import { useStableHandlers } from "@/hooks/useStableHandlers";
import { listen, useScoped, useScopedLayout } from "@/lib/scoped";
import { onDemand } from "../../lib/lazyWithPreload";
import type { ConnectedCardModalProps } from "./ConnectedCardModal";
import { cardModalFrameClass } from "./cardModalFrame";
import { OpeningCardDialog } from "./OpeningCardDialog";

const CardModalOnDemand = onDemand(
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

export const preloadCardModal = CardModalOnDemand.preload;

const dialogGone = Effect.sync(
  () => document.querySelector("[data-card-frame]") === null
).pipe(
  Effect.repeat({
    schedule: Schedule.spaced("16 millis"),
    until: (gone) => gone,
  })
);

/**
 * The card dialog, which starts as an outline while its code loads. Either
 * one can be closing, or be gone before it says it closed, so the focus goes
 * back from here, once neither is on the page.
 */
export function LazyConnectedCardModal({
  returnFocus,
  ...props
}: ConnectedCardModalProps & { returnFocus?: (cardId: string) => boolean }) {
  const { cardId, open } = props;
  const placeFocusBack = useDialogReturnFocus(open);
  const closingCardId = useRetainedWhileClosing(cardId, open);
  const { giveFocusBack } = useStableHandlers({
    giveFocusBack: () => {
      if (!(closingCardId && returnFocus?.(closingCardId))) {
        placeFocusBack();
      }
    },
  });
  useScoped(
    () =>
      open
        ? Effect.void
        : Effect.andThen(dialogGone, Effect.sync(giveFocusBack)),
    [open, giveFocusBack]
  );
  return <CardModalOnDemand {...props} />;
}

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
  const { close } = useStableHandlers({ close: () => onCancel?.() });
  // The card's own dialog can replace this one between a key and what the key
  // does here, so Escape closes the card at once.
  useScopedLayout(
    () =>
      open
        ? listen<Window, KeyboardEvent>(
            window,
            "keydown",
            (event) => {
              if (event.key === "Escape" && !event.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                close();
              }
            },
            { capture: true }
          )
        : Effect.void,
    [open, close]
  );
  return (
    <EffectView
      component={OpeningCardDialog}
      onEmit={(event) => {
        if (event._tag === "RequestedClose") {
          close();
        }
      }}
      props={{ class: cardModalFrameClass(card), id, open }}
    />
  );
}
