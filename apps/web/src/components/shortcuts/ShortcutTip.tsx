import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import { createPortal } from "react-dom";
import { EffectView } from "@/components/ui/EffectView";
import { I18n } from "@/lib/i18n";

const Props = Schema.Struct({
  anchor: Schema.String,
  keys: Schema.Array(Schema.String),
  label: Schema.String,
  note: Schema.optional(Schema.String),
  open: Schema.Boolean,
  sequence: Schema.optional(Schema.Boolean),
  side: Schema.Literals(["top", "right", "bottom", "left"]),
});
const Close = UiSchema.TaggedEnum({ Close: {} });

// The button it describes is still React's, so the tooltip is placed by the
// button's id and only the popup is drawn here.
const Tip = Html.component({
  name: "ShortcutTip",
  reads: { i18n: I18n },
  props: Props,
  model: Schema.Struct({}),
  message: Close,
  events: Close,
}).make({
  init: () => ({}),
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { anchor, keys, label, note, open, sequence, side } = h.props;
    return Tooltip(h, {
      props: { open, anchor, side, disableHoverablePopup: true },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => Close.Close(),
      },
      view: (tip) =>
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
                    "bg-foreground text-background flex w-fit origin-(--transform-origin) items-center gap-2 rounded-md px-3 py-1.5 text-xs text-balance transition-[opacity,scale] data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0 motion-reduce:transition-none"
                  )
              )
              .children(
                h.span.attr("dir", "auto").children(label),
                note && h.span.class("tabular-nums opacity-60").children(note),
                keys.length > 0 &&
                  h.span
                    .attrs({ "aria-hidden": "true", "data-slot": "kbd-group" })
                    .class("inline-flex items-center gap-1")
                    .children(
                      keys.flatMap((key, index) => [
                        sequence && index > 0
                          ? h.span
                              .class("text-muted-foreground text-xs")
                              .children(
                                h.reads.i18n.t("modals.shortcuts")("then")
                              )
                          : null,
                        h.kbd
                          .attr("data-slot", "kbd")
                          .class(
                            "bg-background/20 text-background dark:bg-background/10 pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center rounded-sm border border-transparent px-1 font-sans text-[11px] leading-none font-medium select-none"
                          )
                          .children(key),
                      ])
                    ),
                tip.arrow(
                  h.div.class(
                    "bg-foreground z-50 size-2.5 rotate-45 rounded-[2px] data-[side=bottom]:-top-1 data-[side=left]:-right-1 data-[side=right]:-left-1 data-[side=top]:-bottom-1"
                  )
                )
              )
          ),
    });
  },
});

export function ShortcutTip({
  onClose,
  ...props
}: typeof Props.Type & { onClose: () => void }) {
  return createPortal(
    <EffectView component={Tip} onEmit={onClose} props={props} />,
    document.body
  );
}
