import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleCheck,
  Copy,
  Download,
  Focus,
  FolderPlus,
  Heart,
  LoaderCircle,
  Maximize2,
  Pencil,
  X,
} from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { kbdGroup } from "@/components/ui/parts";
import {
  tooltipArrow,
  tooltipPopup,
  tooltipPositioner,
} from "@/components/ui/tooltipStyles";
import { ariaKeyShortcut, platformKey } from "@/lib/keyboardShortcuts";

const icons = {
  open: ArrowUpRight,
  download: Download,
  previous: ChevronLeft,
  next: ChevronRight,
  favorite: Heart,
  done: Circle,
  copy: Copy,
  folder: FolderPlus,
  editLink: Pencil,
  close: X,
  expand: Maximize2,
  focus: Focus,
};
const Message = UiSchema.TaggedEnum({
  Activate: {},
  Tip: { open: Schema.Boolean },
});
const Props = Schema.Struct({
  id: Schema.Literals([
    "open",
    "download",
    "previous",
    "next",
    "favorite",
    "done",
    "copy",
    "folder",
    "editLink",
    "close",
    "expand",
    "focus",
  ]),
  label: Schema.String,
  caption: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  /** One key, or the keys pressed together. */
  shortcut: Schema.optional(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
  pressed: Schema.optional(Schema.Boolean),
  disabled: Schema.optional(Schema.Boolean),
  busy: Schema.optional(Schema.Boolean),
  className: Schema.String,
  side: Schema.optional(Schema.Literals(["right", "left"])),
  style: Schema.optional(Schema.String),
});
/** A card action's button, with its tooltip. */
export const ActionButton = Html.component({
  name: "CardActionButton",
  props: Props,
  model: Schema.Boolean,
  message: Message,
  events: Message,
}).make({
  init: () => false,
  update: {
    Activate: ($, event) => ($.props.disabled ? $.model : $.emit(event)),
    Tip: (_, event) => event.open,
  },
  view: (h, open) => {
    const p = h.props;
    const icon = p.id === "done" && p.pressed ? CircleCheck : icons[p.id];
    const keys = p.shortcut ? [p.shortcut].flat() : [];
    const button = h.button
      .attrs({
        type: "button",
        style: p.style,
        "aria-keyshortcuts": keys.length ? ariaKeyShortcut(keys) : undefined,
        "aria-label": p.text ? undefined : p.label,
        "aria-pressed": ariaState(p.pressed),
        "aria-busy": ariaState(p.busy),
        "data-slot": p.text ? "button" : undefined,
      })
      .class(p.className)
      .disabled(!!p.disabled)
      .on("click", Message.Activate());
    const graphic = p.busy
      ? Icon(h, LoaderCircle, { class: "animate-spin" })
      : Icon(h, icon, {
          class:
            p.id === "favorite" && p.pressed
              ? "fill-destructive text-destructive"
              : undefined,
        });
    return Tooltip(h, {
      props: {
        open,
        delay: 300,
        side: p.side ?? "bottom",
        describesTrigger: true,
      },
      onEmit: {
        RequestedOpen: () => Message.Tip({ open: true }),
        RequestedClose: () => Message.Tip({ open: false }),
      },
      view: (tip) =>
        h.div.class("contents").children(
          tip
            .trigger(button)
            .children(
              p.id === "open" && p.text,
              graphic,
              p.id === "download" && p.text,
              p.caption &&
                h.span
                  .attr("aria-hidden", "true")
                  .class("max-w-full truncate text-[11px]")
                  .children(p.caption)
            ),
          tip.positioner(h.div.class(tooltipPositioner)).children(
            tip
              .popup(
                h.div.attr("data-slot", "tooltip-content").class(tooltipPopup)
              )
              .children(
                p.label,
                keys.length > 0 &&
                  kbdGroup(
                    h,
                    keys.map((key) => platformKey(key))
                  ),
                tip.arrow(h.div.class(tooltipArrow))
              )
          )
        ),
    });
  },
});
function ariaState(value?: boolean) {
  if (value === undefined) {
    return;
  }
  return value ? ("true" as const) : ("false" as const);
}
