import { Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { I18n } from "@/lib/i18n";
import { focusMain, MAIN_CONTENT_ID } from "./mainContent";

const Message = UiSchema.TaggedEnum({ Clicked: {} });

class FocusMain extends Command.Service<FocusMain>()("shell/FocusMain", {
  args: {},
}) {
  static readonly layer = this.toLayer(() => focusMain);
}

/** The first Tab stop: jumps past the sidebar to the page. */
export const SkipToContent = Html.component({
  name: "SkipToContent",
  model: Schema.Null,
  message: Message,
  reads: { i18n: I18n },
})
  .make({
    init: () => null,
    update: ($) => $.run(FocusMain.make({})),
    view: (h) =>
      h.a
        .attr("href", `#${MAIN_CONTENT_ID}`)
        .class("skip-to-content")
        // Keeps the hash out of the URL, which holds the library's search.
        .on("click", Message.Clicked(), { preventDefault: true })
        .children(h.reads.i18n.t("appShell")("skipToContent")),
  })
  .pipe(Component.provide(FocusMain.layer));
