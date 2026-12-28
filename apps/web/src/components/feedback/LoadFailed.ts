import { captureClientException } from "@teak/shared/telemetry/clientTelemetry";
import { Effect, Layer, Schema } from "effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { dataOf } from "@/lib/appStore/store";
import { I18n } from "@/lib/i18n";
import { buttonVariants } from "../ui/buttonVariants";

const Message = UiSchema.TaggedEnum({ ClickedRetry: {}, Finished: {} });

class ReportFailure extends Command.Service<ReportFailure>()(
  "feedback/ReportFailure",
  {
    args: { boundary: Schema.String, error: Schema.Defect() },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(({ boundary, error }) =>
    Effect.sync(() => {
      captureClientException(error, { "ui.boundary": boundary });
      return Message.Finished();
    })
  );
}

// A reload asks the server for everything the page needs again.
class ReloadPage extends Command.Service<ReloadPage>()("feedback/ReloadPage", {
  success: Message,
}) {
  static readonly layer = this.toLayer(() =>
    Effect.sync(() => {
      window.location.reload();
      return Message.Finished();
    })
  );
}

/** Stands in for a page whose data couldn't be read. */
export const LoadFailed = Html.component({
  name: "LoadFailed",
  props: Schema.Struct({ boundary: Schema.String, error: Schema.Defect() }),
  model: Schema.Struct({}),
  message: Message,
  reads: { i18n: I18n },
})
  .make({
    init: ($) => $.set({}).run(ReportFailure.make($.props)),
    update: {
      ClickedRetry: ($) => $.run(ReloadPage.make()),
      Finished: ($) => $.model,
    },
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
  })
  .pipe(
    Component.provide(Layer.mergeAll(ReportFailure.layer, ReloadPage.layer))
  );

/** The first read that failed with nothing to show; a failed refresh isn't. */
export const failedRead = (
  ...results: readonly AsyncResult.AsyncResult<unknown, unknown>[]
) =>
  results.find(
    (result): result is AsyncResult.Failure<unknown, unknown> =>
      AsyncResult.isFailure(result) &&
      !result.waiting &&
      dataOf(result) === undefined
  );
