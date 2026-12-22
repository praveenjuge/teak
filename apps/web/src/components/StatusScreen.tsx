import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { Wordmark } from "./ui/brand";
import { buttonVariants } from "./ui/buttonVariants";
import { EffectView } from "./ui/EffectView";

const Message = UiSchema.TaggedEnum({
  ClickedAction: {},
  ClickedSecondary: {},
});

const Status = Html.component({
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
    return h.section
      .class("fixed inset-0 grid place-items-center p-6")
      .children(
        h.div
          .attr("role", role)
          .class("flex max-w-xs flex-col items-center gap-6 text-center")
          .children(
            Wordmark(h, "text-foreground h-6 w-auto"),
            h.p
              .class("text-muted-foreground text-base text-balance")
              .children(message),
            h.div.class("flex flex-col items-center gap-2").children(
              button
                .class(buttonVariants({ className: "min-w-32", size: "lg" }))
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

/** A full page that says what went wrong and offers one way on. */
export function StatusScreen({
  message,
  action,
  onAction,
  role = "alert",
  secondary,
}: {
  message: string;
  action: string;
  onAction: () => void;
  role?: "alert" | "status";
  secondary?: { label: string; disabled: boolean; onClick: () => void };
}) {
  return (
    <EffectView
      component={Status}
      onEmit={(event) =>
        event._tag === "ClickedAction" ? onAction() : secondary?.onClick()
      }
      props={{
        message,
        action,
        role,
        secondary: secondary
          ? { label: secondary.label, disabled: secondary.disabled }
          : null,
      }}
    />
  );
}
