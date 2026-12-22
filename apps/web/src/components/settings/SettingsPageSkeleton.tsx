import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { PanelLeft } from "vadivam";
import { I18n } from "@/lib/i18n";
import { Pathname } from "@/lib/navigation";
import { headerRow, headerStart } from "../app-shell/pageHeaderStyles";
import { EffectView } from "../ui/EffectView";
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

const bar = (h: H, size: string) => skeleton(h, `rounded-full ${size}`);

const tile = (h: H) =>
  h.div
    .class("flex items-center gap-3.5 px-4 py-3.5")
    .children(
      skeleton(h, "size-[18px] shrink-0 rounded"),
      h.div
        .class("flex-1 space-y-2")
        .children(bar(h, "h-3.5 w-24"), bar(h, "h-3 w-40"))
    );

const Skeleton = Html.component({
  name: "SettingsPageSkeleton",
  model: Schema.Null,
  message: Schema.Never,
  reads: { i18n: I18n, pathname: Pathname },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { i18n, pathname } = h.reads;
    return h.div.class("flow-root").children(
      // The live header's button does nothing until the app is here.
      h.div.class("mb-3 border-b border-transparent").children(
        h.div.class(headerRow).children(
          h.div.class(headerStart).children(
            h.span
              .attr("aria-hidden", "true")
              .class(
                "text-muted-foreground -ml-2 flex size-8 shrink-0 items-center justify-center md:hidden"
              )
              .children(Icon(h, PanelLeft, { class: "size-4" })),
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
              .class(settingsSticky, "space-y-4 px-2.5 pt-2")
              .children(
                Array.from({ length: NAV_ROWS }, () => bar(h, "h-4 w-28"))
              )
          ),
        h.div
          .class(settingsContent)
          .children(
            h.span
              .attr("role", "status")
              .class("sr-only")
              .children(i18n.t("settings.skeleton")("loading")),
            h.div
              .attr("aria-hidden", "true")
              .children(
                h.div
                  .class("space-y-2.5 pb-6")
                  .children(bar(h, "h-5 w-24"), bar(h, "h-4 w-64 max-w-full")),
                h.div
                  .class(
                    "flex items-center justify-between gap-4 border-t py-6"
                  )
                  .children(
                    h.div
                      .class("space-y-2")
                      .children(bar(h, "h-4 w-24"), bar(h, "h-3.5 w-56")),
                    h.span.class("h-8 w-24 rounded-full border")
                  ),
                h.div
                  .class("divide-y rounded-xl border")
                  .children(Array.from({ length: TILES }, () => tile(h)))
              )
          )
      )
    );
  },
});

export function SettingsPageSkeleton() {
  return <EffectView component={Skeleton} props={{}} />;
}
