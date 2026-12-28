import "./settings.css";
import { SETTINGS_PATHS } from "@teak/shared/web/webRoutes";
import { Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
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
import { pageHeader, Scrolled } from "../app-shell/effectPageHeader";
import { SidebarToggleButton } from "../sidebar/SidebarToggle";
import { Billing } from "./account";
import { sectionTile } from "./settingsLinks";
import { settingsTitle } from "./settingsTitle";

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
        h.ul.class("settings-nav").children(
          sections.map(({ href, id }) => {
            const current = active === id;
            const page = link(h, href);
            return h.li.children(
              (current ? page.attr("aria-current", "page") : page)
                .class(
                  "settings-nav-link",
                  current
                    ? "settings-nav-link-current"
                    : "settings-nav-link-other"
                )
                .children(
                  sectionTile(h, id, true),
                  h.span.class("settings-nav-label").children(t(id))
                )
            );
          })
        )
      );
    },
  })
  .pipe(Component.provide(navigationCommands));

/** The bar at the top of every Settings page. */
export const SettingsHeader = Html.component({
  name: "SettingsHeader",
  model: Schema.Struct({}),
  message: Message,
  reads: { i18n: I18n, pathname: Pathname, scrolled: Scrolled },
})
  .make({
    init: () => ({}),
    update: ($, message) => $.run(follow(message)),
    view: (h) => {
      const { i18n, pathname, scrolled } = h.reads;
      return pageHeader(h, {
        leading: SidebarToggleButton(h, { props: { class: "flush-start" } }),
        scrolled,
        title: settingsTitle(h, i18n, pathname, (title) =>
          link(h, SETTINGS_PATHS.account)
            .class("settings-crumb")
            .children(title)
        ),
      });
    },
  })
  .pipe(Component.provide(navigationCommands));
