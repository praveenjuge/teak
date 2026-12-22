import { SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { ChevronRight } from "vadivam";
import { dataOf } from "@/lib/appStore/store";
import { I18n } from "@/lib/i18n";
import {
  follow,
  link,
  linkMessages,
  navigationCommands,
  Pathname,
} from "@/lib/navigation";
import {
  settingsSectionForPath,
  visibleSettingsSections,
} from "@/lib/settingsSections";
import { Icon } from "../ui/Icon";
import { Billing } from "./account";
import { sectionTile } from "./settingsLinks";

const Message = UiSchema.TaggedEnum(linkMessages);

/** The links to every Settings page, beside each one on a wide screen. */
export const SettingsNav = Html.component({
  name: "SettingsNav",
  model: Schema.Struct({}),
  message: Message,
  reads: { billing: Billing, i18n: I18n, pathname: Pathname },
})
  .make({
    init: () => ({}),
    update: ($, message) => $.run(follow(message)),
    view: (h) => {
      const { billing, i18n, pathname } = h.reads;
      const t = i18n.t("settings.nav");
      const active = settingsSectionForPath(pathname)?.id;
      const sections = visibleSettingsSections(
        dataOf(billing)?.enabled ?? true
      );
      return h.nav.attr("aria-label", t("label")).children(
        h.ul.class("space-y-0.5").children(
          sections.map(({ href, id }) => {
            const current = active === id;
            const page = link(h, href);
            return h.li.children(
              (current ? page.attr("aria-current", "page") : page)
                .class(
                  "flex min-h-8 items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm leading-5 transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
                  current
                    ? "bg-accent text-foreground font-medium"
                    : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
                )
                .children(
                  sectionTile(h, id, true),
                  h.span.class("min-w-0 break-words").children(t(id))
                )
            );
          })
        )
      );
    },
  })
  .pipe(Component.provide(navigationCommands));

/** "Settings", or "Settings > Security" on a page under it. */
export const SettingsTitle = Html.component({
  name: "SettingsTitle",
  model: Schema.Struct({}),
  message: Message,
  reads: { i18n: I18n, pathname: Pathname },
})
  .make({
    init: () => ({}),
    update: ($, message) => $.run(follow(message)),
    view: (h) => {
      const { i18n, pathname } = h.reads;
      const t = i18n.t("settings");
      const title = t("header.title");
      const id = settingsSectionForPath(pathname)?.id ?? "account";
      const label =
        id === "account"
          ? title
          : h.span.class("flex min-w-0 items-center gap-2").children(
              link(h, SETTINGS_PATHS.account)
                .class(
                  "text-muted-foreground hover:text-foreground shrink-0 transition-colors"
                )
                .children(title),
              Icon(h, ChevronRight, {
                class: "text-muted-foreground size-3.5 shrink-0",
              }),
              h.span
                .attr("aria-current", "page")
                .class("truncate")
                .children(t(`nav.${id}`))
            );
      return h.div
        .class("flex min-w-0 items-center gap-2 pr-2 max-sm:flex-1")
        .children(
          h.h1
            .attr("dir", "auto")
            .class("min-w-0 truncate text-sm font-medium")
            .children(label)
        );
    },
  })
  .pipe(Component.provide(navigationCommands));
