import { Deferred, Effect, Queue, Schema, Stream } from "effect";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { listen, whenIdle } from "@/lib/scoped";
import { cardElement, cardIdOf } from "../cards/cardElement";

/** `Sortable`'s marks, spelled here so its code can load later. */
export const LIST = "data-sortable-list";
export const ITEM = "data-sortable-item";
export const HANDLE = "data-sortable-handle";

export const StripReport = UiSchema.TaggedEnum({
  Moved: { from: Schema.Number, to: Schema.Number },
  /** Cards can be dragged now. */
  Sortable: {},
});

/**
 * Alt with an arrow moves the focused card, and so does dragging it, whose
 * code loads once the browser is idle, to keep it out of the first load.
 */
export const TrackStrip = Mount.makeStream(
  "TrackStrip",
  { args: { ids: Schema.Array(Schema.String) } },
  (list: HTMLElement, args, changes) =>
    Stream.callback<typeof StripReport.Type>((queue) =>
      Effect.gen(function* () {
        let { ids } = args;
        let refocus: string | null = null;
        const move = (from: number, to: number) => {
          Queue.offerUnsafe(queue, StripReport.Moved({ from, to }));
        };
        yield* listen(list, "keydown", (event: KeyboardEvent) => {
          const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
          const cardId = cardIdOf(event.target as HTMLElement);
          if (
            step === undefined ||
            !cardId ||
            !event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey ||
            event.repeat ||
            event.defaultPrevented
          ) {
            return;
          }
          const from = ids.indexOf(cardId);
          const to = from + step;
          if (from >= 0 && to >= 0 && to < ids.length) {
            event.preventDefault();
            refocus = cardId;
            move(from, to);
          }
        });

        const idle = yield* Deferred.make<void>();
        yield* whenIdle(Deferred.succeed(idle, undefined));
        yield* Deferred.await(idle).pipe(
          Effect.andThen(Effect.tryPromise(() => import("./stripDrag"))),
          Effect.flatMap(({ trackStrip }) => trackStrip(list, move)),
          Effect.andThen(
            Effect.sync(() => Queue.offerUnsafe(queue, StripReport.Sortable()))
          ),
          Effect.ignore,
          Effect.forkScoped
        );

        yield* Stream.runForEach(changes, (next) =>
          Effect.sync(() => {
            if (next.ids === ids) {
              return;
            }
            ({ ids } = next);
            // The browser drops focus from an element that moves in the page.
            if (refocus !== null) {
              cardElement(list, refocus)?.focus();
              refocus = null;
            }
          })
        ).pipe(Effect.forkScoped);
      })
    )
);
