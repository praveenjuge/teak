import "./settings.css";
import { Cause, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { ArrowUpRight } from "vadivam";
import { I18n, type Translations } from "@/lib/i18n";
import { failedRead, LoadFailed } from "../feedback/LoadFailed";
import { Icon } from "../ui/Icon";
import { ApiKeys, ApiKeysSection } from "./ApiKeysSection";
import { EmailSaving, EmailSection } from "./EmailSection";
import { settingsList, settingsPage } from "./settingsView";
import "@/lib/settingsEnglish";

const ALL_APPS_URL = "https://teakvault.com/apps";

type AppLinkId = "chrome" | "firefox" | "apple" | "android" | "raycast";

const APP_LINKS: readonly {
  href: string;
  id: AppLinkId;
  logo: string;
}[] = [
  {
    id: "chrome",
    logo: "/app/platform-icons/chrome.svg",
    href: "https://chromewebstore.google.com/detail/teak/negnmfifahnnagnbnfppmlgfajngdpob",
  },
  {
    id: "firefox",
    logo: "/app/platform-icons/firefox.svg",
    href: "https://addons.mozilla.org/firefox/addon/teak/",
  },
  {
    id: "apple",
    logo: "/app/platform-icons/apple.svg",
    href: "https://apps.apple.com/us/app/teak-save-inspirations/id6756574989",
  },
  {
    id: "android",
    logo: "/app/platform-icons/android.svg",
    href: "https://play.google.com/store/apps/details?id=com.praveenjuge.teak",
  },
  {
    id: "raycast",
    logo: "/app/platform-icons/raycast.svg",
    href: "https://www.raycast.com/praveenjuge/teak-raycast",
  },
];

function apps(h: Html.H<never>, { t: translations }: Translations) {
  const t = translations("settings.integrations");
  const get = t("get");
  return settingsList(
    h,
    {
      id: "apps",
      title: t("appsTitle"),
      action: h.a
        .attrs({ href: ALL_APPS_URL, rel: "noopener", target: "_blank" })
        .class("apps-link")
        .children(t("allApps"), Icon(h, ArrowUpRight, { class: "icon-sm" })),
    },
    APP_LINKS.map(({ href, id, logo }) => {
      const name = t(`apps.${id}`);
      return h.a
        .attrs({
          href,
          rel: "noopener",
          target: "_blank",
          "aria-label": t("opensInNewTab", { name: `${name} ${get}` }),
        })
        .class("app-row")
        .children(
          h.span.class("app-row-main").children(
            h.span
              .attr("aria-hidden", "true")
              .class("app-row-tile")
              .children(
                h.img
                  .attrs({
                    src: logo,
                    alt: "",
                    width: "18",
                    height: "18",
                  })
                  .class("app-row-logo")
              ),
            h.span.class("app-row-name").children(name)
          ),
          " ",
          h.span
            .class("app-row-action")
            .children(get, Icon(h, ArrowUpRight, { class: "icon-sm" }))
        );
    })
  );
}

export const IntegrationsSettings = Html.component({
  name: "IntegrationsSettings",
  model: Schema.Struct({}),
  message: Schema.Never,
  reads: { email: EmailSaving, i18n: I18n, keys: ApiKeys },
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => {
    const failed = failedRead(h.reads.email, h.reads.keys);
    if (failed) {
      return LoadFailed(h, {
        props: { boundary: "settings", error: Cause.squash(failed.cause) },
      });
    }
    return settingsPage(
      h,
      h.reads.i18n.t("settings.pages")("integrations.title"),
      EmailSection(h, {}),
      ApiKeysSection(h, {}),
      apps(h, h.reads.i18n)
    );
  },
});
