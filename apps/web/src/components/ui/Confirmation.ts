import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { AlertDialog } from "effect/ui/kit/AlertDialog";
import * as UiSchema from "effect/ui/UiSchema";
import { buttonVariants } from "./buttonVariants";
import { dialogBackdrop, dialogPopup, dialogViewport } from "./dialogStyles";

const Answer = UiSchema.TaggedEnum({ Cancel: {}, Confirm: {}, Closed: {} });
/** Asks before something that can't be undone. */
export const Confirmation = Html.component({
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
          .class("dialog-header")
          .children(
            d
              .title(
                h.h2.attr("data-slot", "dialog-title").class("dialog-title")
              )
              .children(h.props.title),
            d
              .description(
                h.p.attr("data-slot", "dialog-description").class("note")
              )
              .children(h.props.description)
          );
        const footer = h.div
          .attr("data-slot", "dialog-footer")
          .class("dialog-footer")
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
          .class("no-box")
          .children(
            d
              .portal(h.div)
              ?.children(
                d.backdrop(
                  h.div
                    .attr("data-slot", "dialog-overlay")
                    .class(dialogBackdrop, "backdrop-dark")
                ),
                d
                  .viewport(h.div.class(dialogViewport))
                  .children(
                    d
                      .popup(
                        h.div
                          .attr("data-slot", "dialog-content")
                          .class(dialogPopup, "dialog-form")
                      )
                      .children(header, footer)
                  )
              )
          );
      },
    }),
});
