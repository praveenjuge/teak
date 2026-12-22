import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import { kbdGroup } from "@/components/ui/parts";
import {
  tooltipArrow,
  tooltipPopup,
  tooltipPositioner,
} from "@/components/ui/tooltipStyles";
import { I18n } from "@/lib/i18n";

export const TipProps = Schema.Struct({
  anchor: Schema.String,
  keys: Schema.Array(Schema.String),
  label: Schema.String,
  note: Schema.optional(Schema.String),
  open: Schema.Boolean,
  sequence: Schema.optional(Schema.Boolean),
  side: Schema.Literals(["top", "right", "bottom", "left"]),
});
const Close = UiSchema.TaggedEnum({ Close: {} });

/**
 * A tooltip's popup, placed by the id of the control it names. It loads on its
 * own, so a page that opens no tooltip doesn't wait for it.
 */
export const TipPopup = Html.component({
  name: "ShortcutTip",
  reads: { i18n: I18n },
  props: TipProps,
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
        tip.positioner(h.div.class(tooltipPositioner)).children(
          tip
            .popup(
              h.div.attr("data-slot", "tooltip-content").class(tooltipPopup)
            )
            .children(
              h.span.attr("dir", "auto").children(label),
              note && h.span.class("tabular-nums opacity-60").children(note),
              keys.length > 0 &&
                kbdGroup(h, keys, {
                  between: sequence
                    ? h.reads.i18n.t("modals.shortcuts")("then")
                    : undefined,
                }),
              tip.arrow(h.div.class(tooltipArrow))
            )
        ),
    });
  },
});
