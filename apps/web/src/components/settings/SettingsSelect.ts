import "./settings.css";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { makeSelect } from "effect/ui/kit/Select";
import * as UiSchema from "effect/ui/UiSchema";
import { Check, ChevronDown, ChevronUp, LoaderCircle } from "vadivam";
import { Icon } from "@/components/ui/Icon";

export function makeSettingsSelect<
  const N extends string,
  const T extends string,
>(name: N, values: readonly T[]) {
  const Value = Schema.Literals(values);
  const Select = makeSelect({ value: Value });
  const Message = UiSchema.TaggedEnum({
    Toggled: { open: Schema.Boolean },
    Picked: { value: Value },
  });
  const Props = Schema.Struct({
    selected: Schema.NullOr(Value),
    items: Schema.Array(Schema.Struct({ value: Value, label: Schema.String })),
    placeholder: Schema.String,
    languageNames: Schema.Boolean,
    pending: Schema.Boolean,
    label: Schema.String,
    saving: Schema.String,
    uiLocale: Schema.String,
    secondary: Schema.Record(Schema.String, Schema.NullOr(Schema.String)),
  });
  const arrow = "select-arrow";
  const component = Html.component({
    name,
    props: Props,
    model: Schema.Struct({ open: Schema.Boolean }),
    message: Message,
    events: Schema.TaggedStruct("Picked", { value: Value }),
  }).make({
    init: () => ({ open: false }),
    update: {
      Toggled: ($, { open }) => $.evolve({ open }),
      Picked: ($, message) => $.emit(message),
    },
    view: (h, { open }) => {
      const { items, selected, pending, label, saving, uiLocale, secondary } =
        h.props;
      return Select(h, {
        props: {
          open,
          items,
          value: selected,
          disabled: pending,
          align: "end",
          alignItemWithTrigger: false,
          sideOffset: 4,
        },
        onEmit: {
          RequestedOpen: () => Message.Toggled({ open: true }),
          RequestedClose: () => Message.Toggled({ open: false }),
          Picked: ({ value }) =>
            typeof value === "string" ? Message.Picked({ value }) : undefined,
          Settled: () => undefined,
        },
        view: (select) => {
          const options = items.map(({ label: name, value }) =>
            select
              .item({
                element: h.div
                  .attr("lang", h.props.languageNames ? value : uiLocale)
                  .attr("data-slot", "select-item")
                  .class("menu-item highlightable select-item"),
                value,
              })
              .children(
                select
                  .itemIndicator({
                    element: h.span.class("select-item-check"),
                    value,
                  })
                  ?.children(
                    Icon(h, Check, {
                      class: "icon-md muted",
                    })
                  ),
                select
                  .itemText(h.div.class("row"))
                  .children(
                    name,
                    secondary[value]
                      ? h.span
                          .class("muted")
                          .attr("lang", uiLocale)
                          .children(secondary[value])
                      : undefined
                  )
              )
          );
          const popup = select
            .popup(
              h.div
                .attr("aria-label", label)
                .attr("data-slot", "select-content")
                .class("popup-motion popup-scroll select-popup")
            )
            .children(
              select
                .scrollUpArrow({
                  element: h.div.class(arrow, "select-arrow-up"),
                })
                ?.children(Icon(h, ChevronUp, { class: "icon-md" })),
              select.list(h.div.class("select-list")).children(options),
              select
                .scrollDownArrow({
                  element: h.div.class(arrow, "select-arrow-down"),
                })
                ?.children(Icon(h, ChevronDown, { class: "icon-md" }))
            );
          return h.div.class("row").children(
            pending
              ? h.span
                  .attrs({ role: "status", "aria-label": saving })
                  .children(Icon(h, LoaderCircle, { class: "icon-md spin" }))
              : undefined,
            select
              .trigger(
                h.button
                  .class(!h.props.languageNames && "select-wide")
                  .attr("aria-label", label)
                  .attr("data-slot", "select-trigger")
                  .class("select-trigger")
              )
              .children(
                select
                  .value(h.span)
                  .children(
                    items.find((item) => item.value === selected)?.label ??
                      h.props.placeholder
                  ),
                select.icon(h.span).children(
                  Icon(h, ChevronDown, {
                    class: "select-trigger-icon",
                  })
                )
              ),
            select.backdrop(h.div.class("select-positioner")),
            select.positioner(h.div.class("positioner")).children(popup)
          );
        },
      });
    },
  });

  return { component, props: Props };
}
