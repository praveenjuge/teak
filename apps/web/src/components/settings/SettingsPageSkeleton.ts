import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { PanelLeft } from "vadivam";
import { I18n } from "@/lib/i18n";
import { Pathname } from "@/lib/navigation";
import { headerRow, headerStart } from "../app-shell/pageHeaderStyles";
import { Icon } from "../ui/Icon";
import { skeleton } from "../ui/parts";
import {
  settingsAside,
  settingsColumns,
  settingsContent,
  settingsSticky,
} from "./settingsLayout";
import { settingsTitle } from "./settingsTitle";

const NAV_ROWS = 6;
const TILES = 5;
type H = Html.H<never>;

const bar = (h: H, size: string) => skeleton(h, `settings-bar ${size}`);

const tile = (h: H) =>
  h.div
    .class("settings-skeleton-link")
    .children(
      skeleton(h, "settings-skeleton-link-icon"),
      h.div
        .class("settings-skeleton-text")
        .children(
          bar(h, "settings-skeleton-link-name"),
          bar(h, "settings-skeleton-link-detail")
        )
    );

export const SettingsPageSkeleton = Html.component({
  name: "SettingsPageSkeleton",
  model: Schema.Null,
  message: Schema.Never,
  reads: { i18n: I18n, pathname: Pathname },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { i18n, pathname } = h.reads;
    return h.div.class("settings-skeleton-page").children(
      // The live header's button does nothing until the app is here.
      h.div.class("settings-skeleton-header").children(
        h.div.class(headerRow).children(
          h.div.class(headerStart).children(
            h.span
              .attr("aria-hidden", "true")
              .class("settings-skeleton-menu")
              .children(Icon(h, PanelLeft, { class: "icon-md" })),
            settingsTitle(h, i18n, pathname)
          )
        )
      ),
      h.div.class(settingsColumns).children(
        h.div
          .attr("aria-hidden", "true")
          .class(settingsAside)
          .children(
            h.div
              .class(settingsSticky, "settings-skeleton-nav")
              .children(
                Array.from({ length: NAV_ROWS }, () =>
                  bar(h, "settings-skeleton-nav-item")
                )
              )
          ),
        h.div
          .class(settingsContent)
          .children(
            h.span
              .attr("role", "status")
              .class("visually-hidden")
              .children(i18n.t("settings.skeleton")("loading")),
            h.div
              .attr("aria-hidden", "true")
              .children(
                h.div
                  .class("settings-skeleton-intro")
                  .children(
                    bar(h, "settings-skeleton-heading"),
                    bar(h, "settings-skeleton-intro-text")
                  ),
                h.div
                  .class("settings-skeleton-section")
                  .children(
                    h.div
                      .class("stack")
                      .children(
                        bar(h, "settings-skeleton-section-name"),
                        bar(h, "settings-skeleton-section-detail")
                      ),
                    h.span.class("settings-skeleton-button")
                  ),
                h.div
                  .class("settings-skeleton-links")
                  .children(Array.from({ length: TILES }, () => tile(h)))
              )
          )
      )
    );
  },
});
