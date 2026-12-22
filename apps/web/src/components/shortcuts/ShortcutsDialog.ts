import { Effect, Schema } from "effect";
import * as Component from "effect/ui/Component";
import * as Html from "effect/ui/html/Html";
import { onlineRetry } from "@/lib/onlineRetry";
import { Overlays } from "@/lib/shortcutsList";

const Sheet = Component.lazy("KeyboardShortcuts", () =>
  Effect.runPromise(
    Effect.tryPromise(() => import("./ShortcutsSheet")).pipe(
      Effect.retry(onlineRetry),
      Effect.map((module) => module.ShortcutsSheet)
    )
  )
);

/** The list of keyboard shortcuts, whose code loads the first time it opens. */
export const ShortcutsDialog = Html.component({
  name: "ShortcutsDialog",
  model: Schema.Null,
  message: Schema.Never,
  reads: { overlays: Overlays },
}).make({
  init: () => null,
  update: () => null,
  view: (h) =>
    h.div
      .class("contents")
      .children(h.reads.overlays.listed && Sheet(h, { props: {} })),
});
