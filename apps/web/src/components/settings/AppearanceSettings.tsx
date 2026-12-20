import { htmlLang, isSupportedLocale } from "@teak/i18n";
import { useTranslations, useUiLocale } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import type * as View from "effect/ui/View";
import { useMemo } from "react";
import { EffectView } from "@/components/ui/EffectView";
import { THEME_OPTIONS, type ThemeValue } from "@/constants/settings";
import type { LanguageSetting } from "@/hooks/useLanguageSetting";
import { useTheme } from "@/hooks/useTheme";
import {
  Language,
  LanguageProps,
  LanguageRow,
  languageItems,
  languageSecondaryNames,
} from "./LanguageRow";
import { Theme, ThemePicker, ThemeProps } from "./ThemeToggle";

interface AppearanceSettingsProps {
  language?: LanguageSetting | null;
  onThemeChange?: (value: ThemeValue) => void;
}

const Changed = UiSchema.TaggedEnum({
  ThemeChanged: { value: Theme },
  LanguageChanged: { value: Language },
});

function row<M>(
  h: Html.H<M>,
  id: string,
  title: string,
  action: View.Children<M>[number]
) {
  return h.div
    .attrs({ id, "data-slot": "settings-row" })
    .class(
      "fallback:min-h-14 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5"
    )
    .children(
      h.div
        .class("min-w-0 flex-1 basis-24 text-sm leading-5 font-normal")
        .children(title),
      h.div
        .class("flex max-w-full shrink-0 flex-wrap items-center gap-2")
        .children(action)
    );
}

const Appearance = Html.component({
  name: "Appearance",
  props: Schema.Struct({
    title: Schema.String,
    theme: ThemeProps,
    languageTitle: Schema.String,
    language: Schema.NullOr(LanguageProps),
  }),
  model: Schema.Struct({}),
  message: Changed,
  events: Changed,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.div.class("contents").children(
      h.h2
        .class("pb-6 text-[22px] leading-7 font-semibold tracking-tight")
        .children(h.props.title),
      h.div
        .attr("data-slot", "settings-group")
        .class("bg-card divide-y overflow-hidden rounded-xl border")
        .children(
          row(
            h,
            "theme",
            h.props.theme.title,
            ThemePicker(h, {
              props: h.props.theme,
              onEmit: {
                Picked: ({ value }) => Changed.ThemeChanged({ value }),
              },
            })
          ),
          h.props.language
            ? row(
                h,
                "language",
                h.props.languageTitle,
                LanguageRow(h, {
                  props: h.props.language,
                  onEmit: {
                    Picked: ({ value }) => Changed.LanguageChanged({ value }),
                  },
                })
              )
            : undefined
        )
    ),
});

export function AppearanceSettings({
  language,
  onThemeChange,
}: AppearanceSettingsProps) {
  const t = useTranslations("settings.appearance");
  const tPages = useTranslations("settings.pages");
  const tTheme = useTranslations("settings.theme");
  const tLanguage = useTranslations("settings.language");
  const uiLocale = htmlLang(useUiLocale());
  const secondary = useMemo(() => languageSecondaryNames(uiLocale), [uiLocale]);
  const { theme, setTheme } = useTheme();
  return (
    <EffectView
      component={Appearance}
      onEmit={(event) => {
        if (event._tag === "ThemeChanged") {
          setTheme(event.value);
          onThemeChange?.(event.value);
        } else {
          language?.onChange(event.value);
        }
      }}
      props={{
        title: tPages("appearance.title"),
        theme: {
          theme,
          title: t("themeTitle"),
          options: THEME_OPTIONS.map(({ label, value }) => ({
            label: tTheme(label),
            name: tTheme(value),
          })),
        },
        languageTitle: t("languageTitle"),
        language: language
          ? {
              uiLocale,
              secondary,
              label: tLanguage("label"),
              saving: tLanguage("saving"),
              pending: language.pending,
              items: languageItems,
              languageNames: true,
              placeholder: "English",
              selected: isSupportedLocale(language.locale)
                ? language.locale
                : null,
            }
          : null,
      }}
    />
  );
}
