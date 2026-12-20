import { useLocation, useRouter } from "@tanstack/react-router";
import { useTranslations } from "@teak/i18n/react";
import { SETTINGS_PATHS } from "@teak/shared/webRoutes";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { useBillingEnabled } from "@/hooks/useBillingEnabled";
import {
  settingsSectionForPath,
  visibleSettingsSections,
} from "@/lib/settingsSections";
import { EffectView } from "../ui/EffectView";
import { anchor, Navigation, SectionId, sectionTile } from "./settingsLinks";

const Nav = Html.component({
  name: "SettingsNav",
  props: Schema.Struct({
    label: Schema.String,
    active: Schema.NullOr(SectionId),
    links: Schema.Array(Schema.Struct({ id: SectionId, label: Schema.String })),
  }),
  model: Schema.Struct({}),
  message: Navigation,
  events: Navigation,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.nav.attr("aria-label", h.props.label).children(
      h.ul.class("space-y-0.5").children(
        h.props.links.map(({ id, label }) => {
          const current = h.props.active === id;
          const link = anchor(h, id);
          return h.li.children(
            (current ? link.attr("aria-current", "page") : link)
              .class(
                "flex min-h-8 items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm leading-5 transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
                current
                  ? "bg-accent text-foreground font-medium"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              )
              .children(
                sectionTile(h, id, true),
                h.span.class("min-w-0 break-words").children(label)
              )
          );
        })
      )
    ),
});

export function SettingsNav() {
  const t = useTranslations("settings.nav");
  const router = useRouter();
  const pathname = useLocation({ select: (location) => location.pathname });
  const sections = visibleSettingsSections(useBillingEnabled());
  return (
    <EffectView
      component={Nav}
      onEmit={(message) => {
        const to = SETTINGS_PATHS[message.id];
        if (message._tag === "Preload") {
          router.preloadRoute({ to });
        } else {
          router.navigate({ to });
        }
      }}
      props={{
        label: t("label"),
        active: settingsSectionForPath(pathname)?.id ?? null,
        links: sections.map(({ id }) => ({ id, label: t(id) })),
      }}
    />
  );
}
