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

const positioner = "positioner";
const itemClass = "menu-item highlightable view-menu-item";
const checkClass = "menu-check";
const heading = "menu-label";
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
              .class(buttonVariants({ variant: "ghost" }), "view-menu-trigger"),
          })
          .children(
            Icon(h, SlidersHorizontal, {
              class:
                p.count || p.ordered
                  ? "view-menu-trigger-icon-active"
                  : "icon-md",
            }),
            h.span
              .attr("aria-hidden", "true")
              .class("desktop-only")
              .children(p.title),
            p.count > 0 &&
              h.span
                .attr("aria-hidden", "true")
                .class("view-menu-count")
                .children(String(p.count)),
            !p.count &&
              p.ordered &&
              h.span.attr("aria-hidden", "true").class("view-menu-dot")
          );
        const divider = () => m.separator(h.div.class("menu-separator"));
        const popup = m
          .popup(
            h.div
              .attr("data-slot", "dropdown-menu-content")
              .class("menu popup-motion popup-scroll menu-md")
          )
          .children(
            p.types.length > 0 && h.div.class(heading).children(p.show),
            p.types.map(({ label, value }) =>
              m
                .checkboxItem({
                  value,
                  element: h.div.class(itemClass, "menu-item-inset"),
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
                      class: "muted",
                    }),
                  label
                )
            ),
            p.clear &&
              m
                .item({
                  value: "clear",
                  element: h.div.class(itemClass, "view-menu-label"),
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
                        "menu-item-inset",
                        value === "revisit" && "view-menu-item-wrap"
                      ),
                      closeOnClick: true,
                    })
                    .children(
                      m
                        .radioItemIndicator({
                          value,
                          element: h.span.class(checkClass),
                        })
                        ?.children(Icon(h, Circle, { class: "icon-dot" })),
                      label,
                      value === "revisit" &&
                        Icon(h, Layers, {
                          class: "muted push-right",
                        }),
                      disabled &&
                        h.span.class("view-menu-note").children(p.empty)
                    )
                )
              ),
            p.save && divider(),
            p.save &&
              m
                .item({
                  value: "save",
                  element: h.div.class(itemClass, "menu-item-flush"),
                })
                .children(Icon(h, FolderSearch), p.save)
          );
        return h.div
          .class("no-box")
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
        h.div.class("no-box").children(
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
                  "reshuffle"
                )
                .on("click", DiceMessage.Roll())
            )
            .children(Icon(h, Dices, { class: "icon-md" })),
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
