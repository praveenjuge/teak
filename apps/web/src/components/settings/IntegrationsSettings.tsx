import { useTranslations } from "@teak/i18n/react";
import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import type { ComponentProps } from "react";
import { ArrowUpRight } from "vadivam";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";
import { ApiKeysPanel } from "./ApiKeysPanel";
import {
  type InboundEmailPanelProps,
  InboundEmailSection,
} from "./InboundEmailPanel";
import { SettingsPageIntro, SettingsStack } from "./SettingsSection";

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

const Apps = Html.component({
  name: "IntegrationApps",
  props: Schema.Struct({
    get: Schema.String,
    title: Schema.String,
    all: Schema.String,
    labels: Schema.Array(
      Schema.Struct({ name: Schema.String, accessibleName: Schema.String })
    ),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: ($) => $.model,
  view: (h) =>
    h.section
      .attrs({
        id: "apps",
        "aria-labelledby": "apps-title",
        "data-slot": "settings-section",
      })
      .class("scroll-mt-20 space-y-2")
      .children(
        h.div
          .class(
            "flex min-h-7 flex-wrap items-center justify-between gap-x-3 px-1"
          )
          .children(
            h.h3
              .attr("id", "apps-title")
              .class("text-muted-foreground text-[13px] leading-5 font-medium")
              .children(h.props.title),
            h.a
              .attrs({ href: ALL_APPS_URL, rel: "noopener", target: "_blank" })
              .class(
                "text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[13px] leading-5"
              )
              .children(
                h.props.all,
                Icon(h, ArrowUpRight, { class: "size-3.5" })
              )
          ),
        h.div
          .attr("data-slot", "settings-group")
          .class("bg-card divide-y overflow-hidden rounded-xl border")
          .children(
            APP_LINKS.map(({ href, logo }, index) => {
              const { name, accessibleName } = h.props.labels[index];
              return h.a
                .attrs({
                  href,
                  rel: "noopener",
                  target: "_blank",
                  "aria-label": accessibleName,
                })
                .class(
                  "flex min-h-12 items-center justify-between gap-4 px-4 py-2.5 outline-none transition-colors hover:bg-accent/50 focus-visible:bg-accent/50"
                )
                .children(
                  h.span
                    .class("flex min-w-0 flex-1 items-center gap-3")
                    .children(
                      h.span
                        .attr("aria-hidden", "true")
                        .class(
                          "flex size-7 shrink-0 items-center justify-center rounded-lg border border-black/5 bg-white"
                        )
                        .children(
                          h.img
                            .attrs({
                              src: logo,
                              alt: "",
                              width: "18",
                              height: "18",
                            })
                            .class("size-[18px] object-contain")
                        ),
                      h.span
                        .class("min-w-0 flex-1 text-sm leading-5")
                        .children(name)
                    ),
                  " ",
                  h.span
                    .class(
                      "text-muted-foreground flex shrink-0 items-center gap-1.5 text-sm"
                    )
                    .children(
                      h.props.get,
                      Icon(h, ArrowUpRight, { class: "size-3.5" })
                    )
                );
            })
          )
      ),
});

export function AppsSection() {
  const t = useTranslations("settings.integrations");
  const get = t("get");
  const labels = APP_LINKS.map(({ id }) => {
    const name = t(`apps.${id}`);
    return {
      name,
      accessibleName: t("opensInNewTab", { name: `${name} ${get}` }),
    };
  });
  return (
    <EffectView
      component={Apps}
      props={{ get, labels, title: t("appsTitle"), all: t("allApps") }}
    />
  );
}

interface IntegrationsSettingsProps {
  apiKeys: ComponentProps<typeof ApiKeysPanel>;
  inboundEmail?: InboundEmailPanelProps;
}

export function IntegrationsSettings({
  apiKeys,
  inboundEmail,
}: IntegrationsSettingsProps) {
  const tPages = useTranslations("settings.pages");
  return (
    <>
      <SettingsPageIntro title={tPages("integrations.title")} />
      <SettingsStack>
        {inboundEmail ? <InboundEmailSection {...inboundEmail} /> : null}
        <AppsSection />
        <ApiKeysPanel {...apiKeys} />
      </SettingsStack>
    </>
  );
}
