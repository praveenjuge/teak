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
  FolderPlus,
  Heart,
  LoaderCircle,
  Pencil,
} from "vadivam";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { ariaKeyShortcut } from "@/lib/keyboardShortcuts";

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
  ]),
  label: Schema.String,
  caption: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  shortcut: Schema.optional(Schema.String),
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
    const button = h.button
      .attrs({
        type: "button",
        style: p.style,
        "aria-keyshortcuts": p.shortcut
          ? ariaKeyShortcut([p.shortcut])
          : undefined,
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
        h.div
          .class("contents")
          .children(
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
            tip
              .positioner(
                h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
              )
              .children(
                tip
                  .popup(
                    h.div
                      .attr("data-slot", "tooltip-content")
                      .class(
                        "bg-foreground text-background flex w-fit origin-(--transform-origin) items-center gap-2 rounded-md px-3 py-1.5 text-xs text-balance transition-[opacity,scale] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
                      )
                  )
                  .children(
                    p.label,
                    p.shortcut &&
                      h.kbd
                        .attrs({ "aria-hidden": "true", "data-slot": "kbd" })
                        .class(
                          "bg-muted text-muted-foreground pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center rounded-sm border px-1 font-sans text-[11px] leading-none font-medium select-none"
                        )
                        .children(p.shortcut),
                    tip.arrow(
                      h.div.class(
                        "bg-foreground z-50 size-2.5 rotate-45 rounded-[2px] data-[side=bottom]:-top-1 data-[side=left]:-right-1 data-[side=right]:-left-1 data-[side=top]:-bottom-1"
                      )
                    )
                  )
              )
          ),
    });
  },
});
export function CardActionButton({
  onClick,
  ...props
}: typeof Props.Type & { onClick: () => void }) {
  return <EffectView component={ActionButton} onEmit={onClick} props={props} />;
}

function ariaState(value?: boolean) {
  if (value === undefined) {
    return;
  }
  return value ? ("true" as const) : ("false" as const);
}
