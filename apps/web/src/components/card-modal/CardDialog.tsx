import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Dialog, DialogDismissReason } from "effect/ui/kit/Dialog";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { type ReactNode, type RefObject, useId, useState } from "react";
import { createPortal } from "react-dom";
import { EffectView } from "@/components/ui/EffectView";
import { useDialogReturnFocus } from "@/hooks/useReturnFocus";
import { useStableHandlers } from "@/hooks/useStableHandlers";
import { CARD_DIALOG_ATTRIBUTE } from "@/lib/keyboardShortcuts";
import { listen, useScoped } from "@/lib/scoped";
import { CARD_MODAL_OVERLAY_CLASS } from "./cardModalFrame";

const Message = UiSchema.TaggedEnum({
  Close: { reason: DialogDismissReason },
  Closed: {},
  Ready: {},
});

const Slot = Mount.make("CardDialogSlot", {}, (_node: HTMLDivElement) =>
  Effect.succeed(Message.Ready())
);

const Shell = Html.component({
  name: "CardDialog",
  props: Schema.Struct({
    busy: Schema.Boolean,
    class: Schema.String,
    contentId: Schema.String,
    description: Schema.NullOr(Schema.String),
    id: Schema.String,
    open: Schema.Boolean,
    origin: Schema.optional(Schema.String),
    shows: Schema.NullOr(Schema.Literals(["title", "description"])),
    title: Schema.String,
  }),
  model: Schema.Struct({}),
  message: Message,
  events: Message,
}).make({
  init: () => ({}),
  update: ($, event) => $.emit(event),
  view: (h) => {
    const p = h.props;
    const hiddenIf = (hidden: boolean) => (hidden ? "true" : undefined);
    return Dialog(h, {
      // Focus starts on the card itself and, on the way back, goes to its
      // tile, which may not be the one that opened the dialog.
      props: { finalFocus: false, id: p.id, initialFocus: false, open: p.open },
      onEmit: {
        RequestedClose: ({ reason }) => Message.Close({ reason }),
        RequestedOpen: () => undefined,
        Settled: ({ open }) => (open ? undefined : Message.Closed()),
      },
      view: (d) =>
        h.div.class("contents").children(
          d.portal(h.div)?.children(
            d
              .backdrop(
                h.div
                  .attr("data-slot", "dialog-overlay")
                  .class(CARD_MODAL_OVERLAY_CLASS)
              )
              ?.children(),
            d
              .popup(
                h.div
                  .attrs({
                    [CARD_DIALOG_ATTRIBUTE]: p.busy ? undefined : "",
                    "aria-busy": hiddenIf(p.busy),
                    "data-slot": "dialog-content",
                  })
                  .class(p.class)
                  .style({ transformOrigin: p.origin })
              )
              .children(
                d
                  .title(h.h2.class("sr-only"))
                  .attr("aria-hidden", hiddenIf(p.shows === "title"))
                  .children(p.title),
                p.description !== null &&
                  d
                    .description(h.p.class("sr-only"))
                    .attr("aria-hidden", hiddenIf(p.shows === "description"))
                    .children(p.description),
                h.div
                  .attr("id", p.contentId)
                  .class("contents")
                  .onMount(Slot())
                  .children()
              )
          )
        ),
    });
  },
});

/**
 * The card dialog's frame, drawn by Effect UI. Its contents are still
 * React's, placed inside the frame once that is on the page.
 */
export function CardDialog({
  busy = false,
  children,
  className,
  description,
  onClosed,
  onKeyDown,
  onRequestClose,
  open,
  origin,
  popupRef,
  shows = null,
  title,
}: {
  busy?: boolean;
  children: ReactNode;
  className: string;
  description?: string;
  /** Returns whether it placed focus itself. */
  onClosed?: () => boolean | undefined;
  /** A key pressed anywhere in the dialog, that its contents left alone. */
  onKeyDown?: (event: KeyboardEvent) => void;
  onRequestClose: (reason: DialogDismissReason) => void;
  open: boolean;
  /** Where the dialog grows from, as a CSS `transform-origin`. */
  origin?: string;
  popupRef?: RefObject<HTMLElement | null>;
  /** What the contents already show, so it isn't read out twice. */
  shows?: "title" | "description" | null;
  title: string;
}) {
  const id = useId();
  const contentId = `${id}-content`;
  const [content, setContent] = useState<HTMLElement | null>(null);
  const returnFocus = useDialogReturnFocus(open);
  const { keyDown } = useStableHandlers({
    keyDown: (event: KeyboardEvent) => onKeyDown?.(event),
  });
  useScoped(() => {
    const popup = content && document.getElementById(id);
    return popup ? listen(popup, "keydown", keyDown) : Effect.void;
  }, [content, id, keyDown]);
  return (
    <>
      <EffectView
        component={Shell}
        onEmit={(event) => {
          switch (event._tag) {
            case "Ready":
              if (popupRef) {
                popupRef.current = document.getElementById(id);
              }
              setContent(document.getElementById(contentId));
              break;
            case "Close":
              onRequestClose(event.reason);
              break;
            case "Closed":
              if (popupRef) {
                popupRef.current = null;
              }
              setContent(null);
              if (!onClosed?.()) {
                returnFocus();
              }
              break;
            default:
              break;
          }
        }}
        props={{
          busy,
          class: className,
          contentId,
          description: description ?? null,
          id,
          open,
          origin,
          shows,
          title,
        }}
      />
      {content ? createPortal(children, content) : null}
    </>
  );
}
