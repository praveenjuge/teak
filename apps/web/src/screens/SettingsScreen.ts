import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { SETTINGS_PAGES } from "@/app/settingsPages";
import { PageFailed } from "@/components/feedback/PageFailed";
import { SettingsHeader, SettingsNav } from "@/components/settings/SettingsNav";
import {
  settingsAside,
  settingsColumns,
  settingsContent,
  settingsSticky,
} from "@/components/settings/settingsLayout";

/** Settings: its links, and the page picked from them. */
export const SettingsScreen = Html.component({
  name: "SettingsScreen",
  props: Schema.Struct({
    section: Schema.Literals([
      "account",
      "appearance",
      "data",
      "integrations",
      "plan",
      "security",
    ]),
  }),
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div.class("no-box").children(
      SettingsHeader(h, { key: "header", props: {} }),
      h.div.class("page-body").children(
        h.div.class(settingsColumns).children(
          h.aside
            .class(settingsAside)
            .children(
              h.div
                .class(settingsSticky)
                .children(SettingsNav(h, { key: "nav", props: {} }))
            ),
          h.div
            .attr("data-slot", "settings-content")
            .class(settingsContent)
            .children(
              SETTINGS_PAGES[h.props.section](h, {
                key: h.props.section,
                fallback: (result) =>
                  result._tag === "Failure"
                    ? PageFailed(h, {
                        key: "failed",
                        props: { boundary: "settings", cause: result.cause },
                      })
                    : h.div,
                props: {},
              })
            )
        )
      )
    ),
});
