import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { EffectView } from "@/components/ui/EffectView";
import { spinner } from "@/components/ui/parts";
import { I18n } from "@/lib/i18n";
import { Pathname } from "@/lib/navigation";
import { isSettingsPath } from "@/lib/settingsSections";
import { SettingsPageSkeleton } from "../settings/SettingsPageSkeleton";

const Loading = Html.component({
  name: "AppLoading",
  props: Schema.Struct({ fullScreen: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
  reads: { i18n: I18n, pathname: Pathname },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const { fullScreen } = h.props;
    const { i18n, pathname } = h.reads;
    if (fullScreen && isSettingsPath(pathname)) {
      return h.div
        .attr("data-slot", "page-loading")
        .children(SettingsPageSkeleton(h, { key: "settings", props: {} }));
    }
    return (fullScreen ? h.section : h.div)
      .attr("data-slot", "page-loading")
      .class(
        fullScreen
          ? "grid min-h-screen w-full place-items-center"
          : "flex items-center justify-center"
      )
      .children(spinner(h, i18n.t("ui")("loading")));
  },
});

export const AppLoading = ({ fullscreen }: { fullscreen: boolean }) => (
  <EffectView component={Loading} props={{ fullScreen: fullscreen }} />
);
