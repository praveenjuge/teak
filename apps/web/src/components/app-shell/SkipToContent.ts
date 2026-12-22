import { Effect, Schema } from "effect";
import * as Command from "effect/ui/Command";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import * as UiSchema from "effect/ui/UiSchema";
import { I18n } from "@/lib/i18n";
import { heard } from "@/lib/scoped";
import { MAIN_CONTENT_ID } from "./mainContent";

const Message = UiSchema.TaggedEnum({ Clicked: {} });

// `main` takes focus only for this jump, so a click inside the page doesn't
// focus it; the next Tab goes to the page's first control.
class FocusMain extends Command.Service<FocusMain>()("shell/FocusMain", {
  args: {},
}) {
  static readonly layer = this.toLayer(() =>
    Effect.gen(function* () {
      const main = document.getElementById(MAIN_CONTENT_ID);
      if (!main) {
        return;
      }
      main.setAttribute("tabindex", "-1");
      main.focus();
      yield* heard(main, "blur").pipe(
        Effect.andThen(Effect.sync(() => main.removeAttribute("tabindex"))),
        Effect.forkDetach({ startImmediately: true })
      );
    })
  );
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
        .class(
          "bg-background focus-visible:ring-ring sr-only rounded-full px-4 py-2 text-sm font-medium shadow-md outline-none focus-visible:not-sr-only focus-visible:fixed focus-visible:top-3 focus-visible:left-3 focus-visible:z-[100] focus-visible:ring-[3px]"
        )
        // Keeps the hash out of the URL, which holds the library's search.
        .on("click", Message.Clicked(), { preventDefault: true })
        .children(h.reads.i18n.t("appShell")("skipToContent")),
  })
  .pipe(Component.provide(FocusMain.layer));
