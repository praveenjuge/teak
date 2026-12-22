import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiAtom from "effect/ui/UiAtom";
import * as UiSchema from "effect/ui/UiSchema";
import { Plus } from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import { I18n } from "@/lib/i18n";
import { addStateAtom } from "./addCard";

const NewActions = Component.lazy("NewMenu", () =>
  Effect.runPromise(
    Effect.map(
      Effect.tryPromise(() => import("./NewActions")),
      (module) => module.NewActions
    )
  )
);
const picked = {
  Picked: {
    value: Schema.Literals(["newNote", "uploadFiles", "recordAudio"]),
  },
};
const Message = UiSchema.TaggedEnum({ ...picked, Pressed: {} });
const NewButtonEvent = UiSchema.TaggedEnum(picked);

const className = "text-muted-foreground size-9 shrink-0 md:hidden";

/** The phone header's New button; the sidebar has its own. */
export const NewButton = Html.component({
  name: "NewButton",
  model: Schema.Struct({ pressed: Schema.Boolean }),
  message: Message,
  events: NewButtonEvent,
  reads: {
    add: UiAtom.share(addStateAtom, { name: "AddState" }),
    i18n: I18n,
  },
}).make({
  init: () => ({ pressed: false }),
  update: {
    Picked: ($, event) => $.emit(NewButtonEvent.Picked(event)),
    Pressed: ($) => $.evolve({ pressed: true }),
  },
  view: (h, { pressed }) => {
    const button = () =>
      h.button
        .attrs({
          "aria-expanded": "false",
          "aria-haspopup": "menu",
          "aria-label": h.reads.i18n.t("forms.addCardActions")("new"),
          "data-slot": "button",
          type: "button",
        })
        .class(buttonVariants({ size: "icon", variant: "ghost" }), className)
        .on("click", Message.Pressed())
        .on(
          "keydown",
          ({ key }) =>
            key === "ArrowDown" || key === "ArrowUp"
              ? Message.Pressed()
              : undefined,
          { preventDefault: true }
        )
        .children(Icon(h, Plus, { class: "size-4" }));
    return h.div.class("contents").children(
      pressed
        ? NewActions(h, {
            key: "new",
            props: {
              add: { ...h.reads.add, newNote: true },
              className,
              phone: true,
            },
            onEmit: {
              Picked: (event) => Message.Picked(event),
              Pointed: () => undefined,
            },
            fallback: button,
          })
        : button()
    );
  },
});
