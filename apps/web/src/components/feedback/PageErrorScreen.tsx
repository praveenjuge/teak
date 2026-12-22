import { captureClientException } from "@teak/shared/clientTelemetry";
import { Effect, Schema } from "effect";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { SidebarToggle } from "@/components/sidebar/SidebarToggle";
import { buttonVariants } from "@/components/ui/buttonVariants";
import { EffectView } from "@/components/ui/EffectView";
import { I18n } from "@/lib/i18n";
import { useScoped } from "@/lib/scoped";
import { reloadingForStaleChunk } from "@/lib/staleChunkReload";

const Message = UiSchema.TaggedEnum({ ClickedRetry: {} });

const PageFailed = Html.component({
  name: "PageFailed",
  model: Schema.Null,
  message: Message,
  events: Message,
  reads: { i18n: I18n },
}).make({
  init: () => null,
  update: ($, message) => $.emit(message),
  view: (h) =>
    h.div
      .attr("role", "alert")
      .class("flex flex-col items-center gap-4 py-24 text-center")
      .children(
        h.p
          .class("text-muted-foreground text-balance")
          .children(h.reads.i18n.t("app.globalError")("message")),
        h.button
          .attrs({ "data-slot": "button", type: "button" })
          .class(buttonVariants({ variant: "outline" }))
          .on("click", Message.ClickedRetry())
          .children(h.reads.i18n.t("common")("tryAgain"))
      ),
});

export function PageErrorScreen({
  boundary,
  error,
  withSidebarToggle = true,
}: {
  boundary: string;
  error: Error;
  withSidebarToggle?: boolean;
}) {
  const reloading = reloadingForStaleChunk();
  useScoped(
    () =>
      Effect.sync(() => {
        if (!reloading) {
          captureClientException(error, { "ui.boundary": boundary });
        }
      }),
    [boundary, error, reloading]
  );
  if (reloading) {
    return null;
  }
  return (
    <>
      {withSidebarToggle ? (
        <div className="flex h-12 items-center md:hidden">
          <SidebarToggle className="-ml-2" />
        </div>
      ) : null}
      <EffectView
        component={PageFailed}
        // A retry would read the same failed queries from the cache; a
        // reload asks the server again.
        onEmit={() => window.location.reload()}
        props={{}}
      />
    </>
  );
}
