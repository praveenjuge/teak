import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Wordmark } from "./ui/brand";
import { buttonVariants } from "./ui/buttonVariants";

const Message = UiSchema.TaggedEnum({
  ClickedAction: {},
  ClickedSecondary: {},
});

/** A full page that says what went wrong and offers one way on. */
export const StatusScreen = Html.component({
  name: "StatusScreen",
  props: Schema.Struct({
    message: Schema.String,
    action: Schema.String,
    role: Schema.Literals(["alert", "status"]),
    secondary: Schema.NullOr(
      Schema.Struct({ label: Schema.String, disabled: Schema.Boolean })
    ),
  }),
  model: Schema.Null,
  message: Message,
  events: Message,
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { action, message, role, secondary } = h.props;
    const button = h.button.attrs({ "data-slot": "button", type: "button" });
    return h.section.class("status-screen").children(
      h.div
        .attr("role", role)
        .class("status-screen-body")
        .children(
          Wordmark(h, "status-screen-logo"),
          h.p.class("lead").children(message),
          h.div.class("status-screen-actions").children(
            button
              .class(
                buttonVariants({
                  className: "status-screen-button",
                  size: "lg",
                })
              )
              .on("click", Message.ClickedAction())
              .children(action),
            secondary &&
              button
                .disabled(secondary.disabled)
                .class(buttonVariants({ variant: "ghost" }))
                .on("click", Message.ClickedSecondary())
                .children(secondary.label)
          )
        )
    );
  },
});
