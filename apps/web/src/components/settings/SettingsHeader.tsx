import { useLocation } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { ChevronRight } from "vadivam";
import { PageHeader } from "@/components/app-shell/PageHeader";
import { SidebarToggle } from "@/components/sidebar";
import { settingsSectionForPath } from "@/lib/settingsSections";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";
import { anchor, Navigation, useSettingsNavigation } from "./settingsLinks";

const Breadcrumb = Html.component({
  name: "SettingsBreadcrumb",
  props: Schema.Struct({
    title: Schema.String,
    page: Schema.NullOr(Schema.String),
  }),
  model: Schema.Null,
  message: Navigation,
  events: Navigation,
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) => {
    const { title, page } = h.props;
    const label = page
      ? h.span.class("flex min-w-0 items-center gap-2").children(
          anchor(h, "account")
            .class(
              "text-muted-foreground hover:text-foreground shrink-0 transition-colors"
            )
            .children(title),
          Icon(h, ChevronRight, {
            class: "text-muted-foreground size-3.5 shrink-0",
          }),
          h.span.attr("aria-current", "page").class("truncate").children(page)
        )
      : title;
    return h.div
      .class("flex min-w-0 items-center gap-2 pr-2 max-sm:flex-1")
      .children(
        h.h1
          .attr("dir", "auto")
          .class("min-w-0 truncate text-sm font-medium")
          .children(label)
      );
  },
});

export function SettingsHeader() {
  const t = useTranslations("settings");
  const section = settingsSectionForPath(
    useLocation({ select: (location) => location.pathname })
  );
  const navigate = useSettingsNavigation();
  const page =
    section && section.id !== "account" ? t(`nav.${section.id}`) : null;
  return (
    <PageHeader
      leading={<SidebarToggle className="-ml-2" />}
      title={
        <EffectView
          component={Breadcrumb}
          onEmit={navigate}
          props={{ title: t("header.title"), page }}
        />
      }
    />
  );
}
