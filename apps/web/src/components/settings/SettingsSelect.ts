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
  const arrow =
    "bg-popover sticky z-10 flex w-full cursor-default items-center justify-center py-1";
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
                  .class(
                    "data-highlighted:bg-accent data-highlighted:text-accent-foreground relative flex w-full cursor-default items-center gap-2 rounded-sm py-1.5 pr-8 pl-2 text-sm outline-hidden select-none"
                  ),
                value,
              })
              .children(
                select
                  .itemIndicator({
                    element: h.span.class(
                      "absolute right-2 flex size-3.5 items-center justify-center"
                    ),
                    value,
                  })
                  ?.children(
                    Icon(h, Check, {
                      class: "text-muted-foreground size-4",
                    })
                  ),
                select
                  .itemText(h.div.class("flex items-center gap-2"))
                  .children(
                    name,
                    secondary[value]
                      ? h.span
                          .class("text-muted-foreground")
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
                .class(
                  "bg-popover text-popover-foreground relative max-h-(--available-height) min-w-[max(8rem,var(--anchor-width))] origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-xl border shadow-md outline-none transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
                )
            )
            .children(
              select
                .scrollUpArrow({ element: h.div.class(arrow, "top-0") })
                ?.children(Icon(h, ChevronUp, { class: "size-4" })),
              select.list(h.div.class("scroll-my-1 p-1")).children(options),
              select
                .scrollDownArrow({
                  element: h.div.class(arrow, "bottom-0"),
                })
                ?.children(Icon(h, ChevronDown, { class: "size-4" }))
            );
          return h.div.class("flex items-center gap-2").children(
            pending
              ? h.span
                  .attrs({ role: "status", "aria-label": saving })
                  .children(
                    Icon(h, LoaderCircle, { class: "size-4 animate-spin" })
                  )
              : undefined,
            select
              .trigger(
                h.button
                  .class(!h.props.languageNames && "min-w-44")
                  .attr("aria-label", label)
                  .attr("data-slot", "select-trigger")
                  .class(
                    "border-input focus-visible:border-ring focus-visible:ring-ring/50 data-placeholder:text-muted-foreground dark:bg-input/30 dark:hover:bg-input/50 flex h-8 w-fit items-center justify-between gap-2 rounded-full border bg-transparent px-3 py-2 text-sm whitespace-nowrap shadow-xs transition-[color,box-shadow] outline-none focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50"
                  )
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
                    class: "text-muted-foreground size-4 opacity-50",
                  })
                )
              ),
            select.backdrop(h.div.class("m-0 border-0 bg-transparent p-0")),
            select
              .positioner(
                h.div.class("m-0 overflow-visible border-0 bg-transparent p-0")
              )
              .children(popup)
          );
        },
      });
    },
  });

  return { component, props: Props };
}
