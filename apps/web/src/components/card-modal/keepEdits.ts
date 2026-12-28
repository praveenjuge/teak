import { Effect, Queue, Schema, Stream } from "effect";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import type { AppServices } from "@/lib/appStore/ui";
import { listen } from "@/lib/scoped";
import { TextUpdate } from "./cardEdits";
import { sendEdits } from "./openCardCommands";

export const keepEditsEvents = {
  /** The page is closing, or going to the background. */
  LeftPage: {},
};
const Message = UiSchema.TaggedEnum(keepEditsEvents);

/**
 * Asks before the page closes on edits that aren't saved, and sends the ones
 * left when the dialog goes with its page.
 */
export const KeepEdits = Mount.makeStream(
  "KeepCardEdits",
  {
    args: {
      cardId: Schema.NullOr(Schema.String),
      saving: Schema.Boolean,
      updates: Schema.Array(TextUpdate),
    },
  },
  (_node: HTMLElement, first, changes) =>
    Stream.callback<typeof Message.Type, never, AppServices>((queue) =>
      Effect.gen(function* () {
        const send = yield* sendEdits;
        let latest = first;
        yield* Effect.addFinalizer(() =>
          latest.cardId && latest.updates.length > 0
            ? Effect.forkDetach(send(latest.cardId, latest.updates))
            : Effect.void
        );
        const leave = () => {
          const waits = latest.saving || latest.updates.length > 0;
          if (waits) {
            Queue.offerUnsafe(queue, Message.LeftPage());
          }
          return waits;
        };
        yield* listen(window, "beforeunload", (event: BeforeUnloadEvent) => {
          if (leave()) {
            event.preventDefault();
            // Older Chrome and Safari need returnValue set to ask.
            event.returnValue = "";
          }
        });
        yield* listen(document, "visibilitychange", () => {
          if (document.visibilityState === "hidden") {
            leave();
          }
        });
        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            latest = next;
          })
        );
      })
    )
);
