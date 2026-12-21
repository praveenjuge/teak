import { Record, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import * as UiSchema from "effect/ui/UiSchema";
import { X } from "vadivam";
import { EffectView } from "@/components/ui/EffectView";
import { Icon } from "@/components/ui/Icon";
import { type FilterChip, filterIcons, moreFiltersClass } from "./filterChips";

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
const Filters = Html.component({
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
              .class(
                "bg-popover text-popover-foreground max-h-(--available-height) w-56 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl border p-1 shadow-md outline-none transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
              )
          )
          .children(
            items.map((chip) =>
              m
                .item({
                  value: chip.value,
                  element: h.div
                    .attr("aria-label", chip.ariaLabel)
                    .class(
                      "relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0"
                    ),
                })
                .children(
                  chip.icon === "hex"
                    ? h.span
                        .class("size-3 shrink-0 rounded-full border")
                        .style({ backgroundColor: chip.label })
                    : Icon(h, filterIcons[chip.icon]),
                  h.span
                    .class("min-w-0 flex-1 truncate")
                    .attr("dir", "auto")
                    .children(
                      chip.prefix &&
                        h.span
                          .class("text-muted-foreground")
                          .children(chip.prefix, " "),
                      chip.excluded &&
                        h.span
                          .attr("aria-hidden", "true")
                          .class("text-muted-foreground")
                          .children("−"),
                      h.span
                        .class(chip.excluded && "text-muted-foreground")
                        .children(chip.label)
                    ),
                  Icon(h, X, { class: "opacity-50" })
                )
            )
          );
        return h.div
          .class("contents")
          .children(
            trigger,
            m
              .positioner(
                h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
              )
              .children(popup)
          );
      },
    });
  },
});

export function FilterMenu({
  chips,
  label,
}: {
  chips: FilterChip[];
  label: string;
}) {
  return (
    <EffectView
      component={Filters}
      onEmit={(event) => {
        if (event._tag === "Remove") {
          chips.find((chip) => chip.key === event.value)?.onRemove();
        }
      }}
      props={{
        label,
        items: chips.map(
          ({ key, ariaLabel, label: text, prefix, excluded, icon }) => ({
            value: key,
            ariaLabel,
            label: text,
            prefix,
            excluded,
            icon,
          })
        ),
      }}
    />
  );
}
