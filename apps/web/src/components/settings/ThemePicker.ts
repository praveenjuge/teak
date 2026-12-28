import "./settings.css";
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

const GROUP = "theme-picker";
const BUTTON = "theme-choice";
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
      h.legend.class("visually-hidden").children(h.props.title),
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
            selected ? "theme-choice-picked" : "theme-choice-other"
          )
          .on("click", Picked.make({ value }))
          .children(Icon(h, icon, { class: "icon-sm" }), name);
      })
    ),
});
