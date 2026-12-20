import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { Icon } from "@/components/ui/Icon";
import { THEME_OPTIONS } from "@/constants/settings";

export const Theme = Schema.Literals(["system", "light", "dark"]);
const Picked = Schema.TaggedStruct("Picked", { value: Theme });
export const ThemeProps = Schema.Struct({
  theme: Theme,
  title: Schema.String,
  options: Schema.Array(
    Schema.Struct({ name: Schema.String, label: Schema.String })
  ),
});

const GROUP = "bg-muted inline-flex min-w-0 rounded-lg p-0.5";
const BUTTON =
  "focus-visible:ring-ring inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors outline-none focus-visible:ring-[3px]";
export const ThemePicker = Html.component({
  name: "ThemePicker",
  model: Schema.Struct({}),
  props: ThemeProps,
  message: Picked,
  events: Picked,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.fieldset.class(GROUP).children(
      h.legend.class("sr-only").children(h.props.title),
      ...THEME_OPTIONS.map(({ icon, value }, i) => {
        const selected = h.props.theme === value;
        const { label, name } = h.props.options[i];
        return h.button
          .attrs({
            "aria-pressed": selected ? "true" : "false",
            "aria-label": label,
            type: "button",
          })
          .class(
            BUTTON,
            selected
              ? "bg-background text-foreground dark:bg-input font-medium shadow-xs"
              : "text-foreground/70 hover:text-foreground [&>svg]:text-foreground [&>svg]:opacity-70 hover:[&>svg]:opacity-100"
          )
          .on("click", Picked.make({ value }))
          .children(Icon(h, icon, { class: "size-3.5" }), name);
      })
    ),
});
