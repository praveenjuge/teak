import { Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import { LoaderCircle } from "vadivam";
import { I18n } from "@/lib/i18n";
import { EffectView } from "../ui/EffectView";
import { Icon } from "../ui/Icon";

const PageLoading = Html.component({
  name: "PageLoading",
  props: Schema.Struct({ fullScreen: Schema.Boolean }),
  model: Schema.Null,
  message: Schema.Never,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    (h.props.fullScreen ? h.section : h.div)
      .attr("data-slot", "page-loading")
      .class(
        h.props.fullScreen
          ? "grid min-h-screen w-full place-items-center"
          : "flex items-center justify-center"
      )
      .children(
        h.span
          .attrs({
            "aria-label": h.reads.i18n.t("ui")("loading"),
            role: "status",
          })
          .children(Icon(h, LoaderCircle, { class: "size-4 animate-spin" }))
      ),
});

export function PageLoadingState({
  fullScreen = true,
}: {
  fullScreen?: boolean;
}) {
  return <EffectView component={PageLoading} props={{ fullScreen }} />;
}
