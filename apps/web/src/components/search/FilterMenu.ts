import { Record, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import { X } from "vadivam";
import { Icon } from "@/components/ui/Icon";
import { filterIcons, moreFiltersClass } from "./filterChips";

const Message = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  Remove: { value: Schema.String },
});
const Row = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  ariaLabel: Schema.String,
  prefix: Schema.optional(Schema.String),
  excluded: Schema.optional(Schema.Boolean),
  icon: Schema.Literals([...Record.keys(filterIcons), "hex"] as const),
});
export const FilterMenu = Html.component({
  name: "FilterMenu",
  props: Schema.Struct({ label: Schema.String, items: Schema.Array(Row) }),
  model: Schema.Boolean,
  message: Message,
  events: Message,
}).make({
  init: () => true,
  update: ($, event) => (event._tag === "Toggle" ? event.open : $.emit(event)),
  view: (h, open) => {
    const { label, items } = h.props;
    return Menu(h, {
      props: { open, items, align: "start", sideOffset: 4 },
      onEmit: {
        RequestedOpen: () => Message.Toggle({ open: true }),
        RequestedClose: () => Message.Toggle({ open: false }),
        Picked: ({ value }) => Message.Remove({ value }),
        Settled: () => undefined,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
      },
      view: (m) => {
        const trigger = m
          .trigger({
            element: h.button
              .attrs({ "aria-label": label, type: "button" })
              .class(moreFiltersClass),
          })
          .children(`+${items.length}`);
        const popup = m
          .popup(
            h.div
              .attr("data-slot", "dropdown-menu-content")
              .class("menu popup-motion popup-scroll filter-menu")
          )
          .children(
            items.map((chip) =>
              m
                .item({
                  value: chip.value,
                  element: h.div
                    .attr("aria-label", chip.ariaLabel)
                    .class("menu-item highlightable filter-menu-item"),
                })
                .children(
                  chip.icon === "hex"
                    ? h.span
                        .class("filter-menu-swatch")
                        .style({ backgroundColor: chip.label })
                    : Icon(h, filterIcons[chip.icon]),
                  h.span
                    .class("truncate-fill")
                    .attr("dir", "auto")
                    .children(
                      chip.prefix &&
                        h.span.class("muted").children(chip.prefix, " "),
                      chip.excluded &&
                        h.span
                          .attr("aria-hidden", "true")
                          .class("muted")
                          .children("−"),
                      h.span
                        .class(chip.excluded && "muted")
                        .children(chip.label)
                    ),
                  Icon(h, X, { class: "half-visible" })
                )
            )
          );
        return h.div
          .class("no-box")
          .children(
            trigger,
            m.positioner(h.div.class("positioner")).children(popup)
          );
      },
    });
  },
});
