import { useHydrated } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { Effect, Schema } from "effect";
import * as BrowserHost from "effect/ui/html/BrowserHost";
import * as Html from "effect/ui/html/Html";
import { useMemo, useRef } from "react";
import { Icon } from "@/components/ui/Icon";
import { THEME_OPTIONS, type ThemeValue } from "@/constants/settings";
import { useTheme } from "@/hooks/useTheme";
import { useElementScope, useScopedLayout } from "@/lib/scoped";

const Theme = Schema.Literals(["system", "light", "dark"]);
const Picked = Schema.TaggedStruct("Picked", { value: Theme });
const Props = Schema.Struct({
  theme: Theme,
  title: Schema.String,
  options: Schema.Array(
    Schema.Struct({ name: Schema.String, label: Schema.String })
  ),
});

const GROUP = "bg-muted inline-flex min-w-0 rounded-lg p-0.5";
const BUTTON =
  "focus-visible:ring-ring inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors outline-none focus-visible:ring-[3px]";
const ThemePicker = Html.component({
  name: "ThemePicker",
  model: Schema.Struct({}),
  props: Props,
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

interface ThemeToggleProps {
  onThemeChange?: (theme: ThemeValue) => void;
}

export function ThemeToggle({ onThemeChange }: ThemeToggleProps) {
  const t = useTranslations("settings.theme");
  const tAppearance = useTranslations("settings.appearance");
  const { theme, setTheme } = useTheme();
  const hydrated = useHydrated();
  const props = useMemo(
    () => ({
      title: tAppearance("themeTitle"),
      theme,
      options: THEME_OPTIONS.map(({ label, value }) => ({
        label: t(label),
        name: t(value),
      })),
    }),
    [t, tAppearance, theme]
  );
  const latest = useRef({ props, onThemeChange, setTheme });
  latest.current = { props, onThemeChange, setTheme };
  const update = useRef<((next: typeof Props.Type) => void) | undefined>(
    undefined
  );
  const mount = useElementScope<HTMLDivElement>(
    (element) =>
      Effect.gen(function* () {
        const root = yield* BrowserHost.mountEffect(
          ThemePicker,
          latest.current.props,
          element,
          {
            head: false,
            onEmit: ({ value }) => {
              latest.current.setTheme(value);
              latest.current.onThemeChange?.(value);
            },
          }
        );
        update.current = root.setProps;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            update.current = undefined;
          })
        );
      }),
    []
  );
  useScopedLayout(() => Effect.sync(() => update.current?.(props)), [props]);

  if (!hydrated) {
    return (
      <div aria-hidden className={GROUP}>
        {props.options.map(({ name }) => (
          <span className={BUTTON} key={name}>
            <span className="size-3.5" />
            {name}
          </span>
        ))}
      </div>
    );
  }
  return <div className="contents" ref={mount} />;
}
