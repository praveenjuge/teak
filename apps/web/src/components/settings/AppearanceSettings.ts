import { htmlLang, isSupportedLocale } from "@teak/shared/i18n";
import { Layer, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import type * as View from "effect/ui/View";
import { THEME_OPTIONS } from "@/constants/settings";
import { clock } from "@/lib/clock";
import { I18n } from "@/lib/i18n";
import { ChangeLanguage, LanguageChanging } from "@/lib/language";
import { PickedTheme, PickTheme } from "@/lib/themeCommand";
import {
  Language,
  LanguageRow,
  languageItems,
  languageSecondaryNames,
} from "./LanguageRow";
import { settingsPage } from "./settingsView";
import { Theme, ThemePicker } from "./ThemePicker";
import "@/lib/settingsEnglish";

const Message = UiSchema.TaggedEnum({
  PickedLanguage: { value: Language },
  PickedTheme: { value: Theme },
  Ticked: {},
});
type H = Html.H<typeof Message.Type>;

function row<R = never>(
  h: H,
  id: string,
  title: string,
  action: View.Input<typeof Message.Type, R>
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

export const AppearanceSettings = Html.component({
  name: "AppearanceSettings",
  /** The server can't know the theme this browser keeps. */
  model: Schema.Struct({ live: Schema.Boolean }),
  message: Message,
  reads: { changing: LanguageChanging, i18n: I18n, theme: PickedTheme },
})
  .make({
    init: () => ({ live: false }),
    update: {
      PickedLanguage: ($, { value }) =>
        $.run(ChangeLanguage.make({ to: value })),
      PickedTheme: ($, { value }) => $.run(PickTheme.make({ theme: value })),
      Ticked: ($) => $.evolve({ live: true }),
    },
    view: (h, { live }) => {
      const { changing, i18n, theme } = h.reads;
      const t = i18n.t("settings.appearance");
      const themes = i18n.t("settings.theme");
      const languages = i18n.t("settings.language");
      const uiLocale = htmlLang(i18n.locale);
      return settingsPage(
        h,
        i18n.t("settings.pages")("appearance.title"),
        h.div
          .attr("data-slot", "settings-group")
          .class("bg-card divide-y overflow-hidden rounded-xl border")
          .children(
            row(
              h,
              "theme",
              t("themeTitle"),
              ThemePicker(h, {
                props: {
                  theme: live ? theme : "system",
                  title: t("themeTitle"),
                  options: THEME_OPTIONS.map(({ label, value }) => ({
                    label: themes(label),
                    name: themes(value),
                  })),
                },
                onEmit: {
                  Picked: ({ value }) => Message.PickedTheme({ value }),
                },
              })
            ),
            row(
              h,
              "language",
              t("languageTitle"),
              LanguageRow(h, {
                props: {
                  uiLocale,
                  secondary: languageSecondaryNames(uiLocale),
                  label: languages("label"),
                  saving: languages("saving"),
                  pending: changing,
                  items: languageItems,
                  languageNames: true,
                  placeholder: "English",
                  selected: isSupportedLocale(i18n.locale) ? i18n.locale : null,
                },
                onEmit: {
                  Picked: ({ value }) => Message.PickedLanguage({ value }),
                },
              })
            )
          )
      );
    },
    subscriptions: () => [clock(() => Message.Ticked())],
  })
  .pipe(
    Component.provide(Layer.mergeAll(ChangeLanguage.layer, PickTheme.layer))
  );
