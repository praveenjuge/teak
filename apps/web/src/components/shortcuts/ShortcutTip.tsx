import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import { createPortal } from "react-dom";
import { EffectView } from "@/components/ui/EffectView";

const Props = Schema.Struct({
  anchor: Schema.String,
  keys: Schema.Array(Schema.String),
  label: Schema.String,
  open: Schema.Boolean,
  side: Schema.Literals(["top", "right", "bottom", "left"]),
});
const Close = UiSchema.TaggedEnum({ Close: {} });

// The button it describes is still React's, so the tooltip is placed by the
// button's id and only the popup is drawn here.
const Tip = Html.component({
  name: "ShortcutTip",
  props: Props,
  model: Schema.Struct({}),
  message: Close,
  events: Close,
}).make({
  init: () => ({}),
  update: ($, event) => $.emit(event),
  view: (h) => {
    const { anchor, keys, label, open, side } = h.props;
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
                label,
                keys.length > 0 &&
                  h.span
                    .attrs({ "aria-hidden": "true", "data-slot": "kbd-group" })
                    .class("inline-flex items-center gap-1")
                    .children(
                      keys.map((key) =>
                        h.kbd
                          .attr("data-slot", "kbd")
                          .class(
                            "bg-background/20 text-background dark:bg-background/10 pointer-events-none inline-flex h-5 w-fit min-w-5 items-center justify-center rounded-sm border border-transparent px-1 font-sans text-[11px] leading-none font-medium select-none"
                          )
                          .children(key)
                      )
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
