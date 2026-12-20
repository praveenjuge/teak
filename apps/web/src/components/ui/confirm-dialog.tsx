import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { AlertDialog } from "effect/ui/kit/AlertDialog";
import * as UiSchema from "effect/ui/UiSchema";
import { useReturnFocus } from "@/hooks/useReturnFocus";
import { buttonVariants } from "./buttonVariants";
import { dialogBackdrop, dialogPopup, dialogViewport } from "./dialogStyles";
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

const Answer = UiSchema.TaggedEnum({ Cancel: {}, Confirm: {}, Closed: {} });
const Confirmation = Html.component({
  name: "Confirmation",
  model: Schema.Struct({}),
  message: Answer,
  events: Answer,
  props: Schema.Struct({
    open: Schema.Boolean,
    title: Schema.String,
    description: Schema.String,
    confirmLabel: Schema.String,
    cancelLabel: Schema.String,
  }),
}).make({
  init: () => ({}),
  update: ($, answer) => $.emit(answer),
  view: (h) =>
    AlertDialog(h, {
      props: { open: h.props.open },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Answer.Cancel(),
        Settled: ({ open }) => (open ? undefined : Answer.Closed()),
      },
      view: (d) => {
        const button = h.button.attrs({
          type: "button",
          "data-slot": "button",
        });
        const header = h.div
          .attr("data-slot", "dialog-header")
          .class("flex flex-col gap-2 text-center sm:text-left")
          .children(
            d
              .title(
                h.h2
                  .attr("data-slot", "dialog-title")
                  .class("text-lg/none font-semibold")
              )
              .children(h.props.title),
            d
              .description(
                h.p
                  .attr("data-slot", "dialog-description")
                  .class("text-muted-foreground text-sm")
              )
              .children(h.props.description)
          );
        const footer = h.div
          .attr("data-slot", "dialog-footer")
          .class("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end")
          .children(
            d
              .initialFocus(
                d.close(button.class(buttonVariants({ variant: "outline" })))
              )
              .children(h.props.cancelLabel),
            button
              .class(buttonVariants({ variant: "destructive" }))
              .on("click", Answer.Confirm())
              .children(h.props.confirmLabel)
          );
        return h.div
          .class("contents")
          .children(
            d
              .portal(h.div)
              ?.children(
                d.backdrop(
                  h.div
                    .attr("data-slot", "dialog-overlay")
                    .class(dialogBackdrop, "bg-black/50 dark:bg-black/80")
                ),
                d
                  .viewport(h.div.class(dialogViewport))
                  .children(
                    d
                      .popup(
                        h.div
                          .attr("data-slot", "dialog-content")
                          .class(dialogPopup, "grid max-w-md gap-4 p-6")
                      )
                      .children(header, footer)
                  )
              )
          );
      },
    }),
});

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
  const restore = useReturnFocus(open);
  return (
    <EffectView
      component={Confirmation}
      onEmit={(answer) => {
        if (answer._tag === "Closed") {
          // An enclosing modal may have moved focus to its own popup.
          const target = restore();
          if (
            target instanceof HTMLElement &&
            (document.activeElement === document.body ||
              target.closest("[role=dialog]")?.contains(document.activeElement))
          ) {
            target.focus({ preventScroll: true });
          }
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
