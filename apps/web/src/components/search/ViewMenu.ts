import { isCardType } from "@teak/shared/constants";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Menu } from "effect/ui/kit/Menu";
import { Tooltip } from "effect/ui/kit/Tooltip";
import * as UiSchema from "effect/ui/UiSchema";
import {
  Check,
  Circle,
  Dices,
  FolderSearch,
  Layers,
  SlidersHorizontal,
} from "vadivam";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { Icon } from "@/components/ui/Icon";
import {
  tooltipArrow,
  tooltipPopup,
  tooltipPositioner,
} from "@/components/ui/tooltipStyles";
import { cardTypeIcons } from "@/lib/cardTypeIcons";

const positioner = "m-0 overflow-visible border-0 bg-transparent p-0";
const itemClass =
  "relative flex cursor-default items-center gap-2 rounded-sm py-1.5 pr-2 text-sm outline-hidden select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:text-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0";
const checkClass =
  "pointer-events-none absolute left-2 flex size-3.5 items-center justify-center";
const heading = "text-muted-foreground px-2 py-1.5 text-xs font-normal";
const Message = UiSchema.TaggedEnum({
  Toggle: { open: Schema.Boolean },
  Pick: { value: Schema.String },
});
const Row = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
  checked: Schema.Boolean,
  disabled: Schema.Boolean,
});
export const ViewMenuProps = Schema.Struct({
  label: Schema.String,
  title: Schema.String,
  show: Schema.String,
  sort: Schema.String,
  count: Schema.Number,
  ordered: Schema.Boolean,
  types: Schema.Array(Row),
  sorts: Schema.Array(Row),
  clear: Schema.NullOr(Schema.String),
  save: Schema.NullOr(Schema.String),
  empty: Schema.String,
});

/** Which card types show and in what order. `Pick` carries the row picked. */
export const ViewMenu = Html.component({
  name: "ViewMenu",
  props: ViewMenuProps,
  model: Schema.Boolean,
  message: Message,
  events: Message,
}).make({
  init: () => false,
  update: ($, event) => (event._tag === "Toggle" ? event.open : $.emit(event)),
  view: (h, open) => {
    const p = h.props;
    const items = [
      ...p.types,
      ...(p.clear ? [{ value: "clear", label: p.clear }] : []),
      ...p.sorts,
      ...(p.save ? [{ value: "save", label: p.save }] : []),
    ];
    return Menu(h, {
      props: { open, items, align: "end", sideOffset: 4 },
      onEmit: {
        RequestedOpen: () => Message.Toggle({ open: true }),
        RequestedClose: () => Message.Toggle({ open: false }),
        Picked: ({ value }) => Message.Pick({ value }),
        Settled: () => undefined,
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
      },
      view: (m) => {
        const trigger = m
          .trigger({
            element: h.button
              .attrs({
                "aria-label": p.label,
                "data-slot": "button",
                type: "button",
              })
              .class(
                buttonVariants({ variant: "ghost" }),
                "text-muted-foreground hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground relative h-9 shrink-0 gap-1.5 px-2.5 font-normal max-lg:w-9 max-lg:px-0"
              ),
          })
          .children(
            Icon(h, SlidersHorizontal, {
              class: p.count || p.ordered ? "size-4 text-primary" : "size-4",
            }),
            h.span
              .attr("aria-hidden", "true")
              .class("max-lg:hidden")
              .children(p.title),
            p.count > 0 &&
              h.span
                .attr("aria-hidden", "true")
                .class(
                  "bg-primary text-primary-foreground flex size-4 items-center justify-center rounded-full text-[10px] font-semibold tabular-nums max-lg:absolute max-lg:top-1 max-lg:right-1 max-lg:size-3.5 max-lg:text-[9px]"
                )
                .children(String(p.count)),
            !p.count &&
              p.ordered &&
              h.span
                .attr("aria-hidden", "true")
                .class(
                  "bg-primary size-1.5 rounded-full max-lg:absolute max-lg:top-2 max-lg:right-2"
                )
          );
        const divider = () =>
          m.separator(h.div.class("bg-border -mx-1 my-1 h-px"));
        const popup = m
          .popup(
            h.div
              .attr("data-slot", "dropdown-menu-content")
              .class(
                "bg-popover text-popover-foreground max-h-(--available-height) w-52 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl border p-1 shadow-md outline-none transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
              )
          )
          .children(
            p.types.length > 0 && h.div.class(heading).children(p.show),
            p.types.map(({ label, value }) =>
              m
                .checkboxItem({
                  value,
                  element: h.div.class(itemClass, "pl-8"),
                  closeOnClick: false,
                })
                .children(
                  m
                    .checkboxItemIndicator({
                      value,
                      element: h.span.class(checkClass),
                    })
                    ?.children(Icon(h, Check)),
                  isCardType(value) &&
                    Icon(h, cardTypeIcons[value], {
                      class: "text-muted-foreground",
                    }),
                  label
                )
            ),
            p.clear &&
              m
                .item({
                  value: "clear",
                  element: h.div.class(itemClass, "pl-2 text-muted-foreground"),
                  closeOnClick: false,
                })
                .children(p.clear),
            p.types.length > 0 && p.sorts.length > 0 && divider(),
            p.sorts.length > 0 && h.div.class(heading).children(p.sort),
            p.sorts.length > 0 &&
              m.radioGroup(h.div).children(
                p.sorts.map(({ value, label, disabled }) =>
                  m
                    .radioItem({
                      value,
                      element: h.div.class(
                        itemClass,
                        "pl-8",
                        value === "revisit" && "flex-wrap"
                      ),
                      closeOnClick: true,
                    })
                    .children(
                      m
                        .radioItemIndicator({
                          value,
                          element: h.span.class(checkClass),
                        })
                        ?.children(
                          Icon(h, Circle, { class: "size-2 fill-current" })
                        ),
                      label,
                      value === "revisit" &&
                        Icon(h, Layers, {
                          class: "text-muted-foreground ml-auto",
                        }),
                      disabled &&
                        h.span
                          .class("text-muted-foreground w-full text-xs")
                          .children(p.empty)
                    )
                )
              ),
            p.save && divider(),
            p.save &&
              m
                .item({
                  value: "save",
                  element: h.div.class(itemClass, "pl-2"),
                })
                .children(Icon(h, FolderSearch), p.save)
          );
        return h.div
          .class("contents")
          .children(
            trigger,
            m.positioner(h.div.class(positioner)).children(popup)
          );
      },
    });
  },
});

const DiceMessage = UiSchema.TaggedEnum({
  Show: { open: Schema.Boolean },
  Roll: {},
});
export const Reshuffle = Html.component({
  name: "Reshuffle",
  props: Schema.Struct({ label: Schema.String }),
  model: Schema.Boolean,
  message: DiceMessage,
  events: DiceMessage,
}).make({
  init: () => false,
  update: ($, event) => (event._tag === "Show" ? event.open : $.emit(event)),
  view: (h, open) =>
    Tooltip(h, {
      props: { open, delay: 300, describesTrigger: true },
      onEmit: {
        RequestedOpen: () => DiceMessage.Show({ open: true }),
        RequestedClose: () => DiceMessage.Show({ open: false }),
      },
      view: (tip) =>
        h.div.class("contents").children(
          tip
            .trigger(
              h.button
                .attrs({
                  "aria-label": h.props.label,
                  "data-slot": "button",
                  type: "button",
                })
                .class(
                  buttonVariants({ size: "icon", variant: "ghost" }),
                  "text-muted-foreground hover:text-foreground size-9 shrink-0"
                )
                .on("click", DiceMessage.Roll())
            )
            .children(Icon(h, Dices, { class: "size-4" })),
          tip
            .positioner(h.div.class(tooltipPositioner))
            .children(
              tip
                .popup(h.div.class(tooltipPopup))
                .children(h.props.label, tip.arrow(h.div.class(tooltipArrow)))
            )
        ),
    }),
});
