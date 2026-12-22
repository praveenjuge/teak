import { Deferred, Effect, Queue, Schedule, Schema, Stream } from "effect";
import * as Mount from "effect/ui/Mount";
import * as UiSchema from "effect/ui/UiSchema";
import { listen, whenIdle } from "@/lib/scoped";
import { CARD_ID_ATTRIBUTE, cardElement, cardIdOf } from "../cards/cardElement";
import { GRID_SELECTOR } from "../grids/gridFocus";

/** `Sortable`'s marks, spelled here so its code can load later. */
export const LIST = "data-sortable-list";
export const ITEM = "data-sortable-item";
export const HANDLE = "data-sortable-handle";

export const StripReport = UiSchema.TaggedEnum({
  Moved: { from: Schema.Number, to: Schema.Number },
  /** Cards can be dragged now. */
  Sortable: {},
});

const MENU = "[role=menu]";

// A closed menu can stay in the page.
const menuGone = Effect.sync(
  () => document.querySelector(`${MENU}[data-open]`) === null
).pipe(
  Effect.repeat({
    schedule: Schedule.spaced("16 millis"),
    until: (gone) => gone,
  }),
  Effect.timeoutOption("1 second")
);

/**
 * Gives the focus to `cardId` once the focused card left the row and the
 * menu that sent it away closed, unless something else took it meanwhile.
 */
const focusAfter = (cardId: string) => {
  const { pathname } = window.location;
  return Effect.andThen(
    menuGone,
    Effect.sync(() => {
      const free =
        document.activeElement === null ||
        document.activeElement === document.body;
      if (free && window.location.pathname === pathname) {
        const card =
          cardElement(document, cardId) ??
          document.querySelector<HTMLElement>(
            `${GRID_SELECTOR} [${CARD_ID_ATTRIBUTE}]`
          );
        card?.focus({ preventScroll: true });
      }
    })
  );
};

/**
 * Follows which of the row's cards has the focus, also while that card's
 * menu is open, and passes it on when the card leaves the row: to the next
 * pinned card, or to the card itself in the grid once the row is gone.
 */
const passFocusOn = (list: HTMLElement) =>
  Effect.gen(function* () {
    let held: string | null = null;
    const inMenu = (target: EventTarget | null) =>
      target instanceof Element && target.closest(MENU) !== null;
    yield* listen(document, "focusin", ({ target }: FocusEvent) => {
      if (target instanceof Element && list.contains(target)) {
        held = target.closest(`[${ITEM}]`)?.getAttribute(ITEM) ?? null;
      } else if (!inMenu(target)) {
        held = null;
      }
    });
    yield* listen(document, "pointerdown", ({ target }: PointerEvent) => {
      if (!(inMenu(target) || list.contains(target as Node))) {
        held = null;
      }
    });
    yield* Effect.addFinalizer(() =>
      held === null ? Effect.void : Effect.forkDetach(focusAfter(held))
    );
    return (before: readonly string[], now: readonly string[]) => {
      if (held === null || now.includes(held)) {
        return Effect.void;
      }
      const place = Math.min(before.indexOf(held), now.length - 1);
      const next = now[place] ?? held;
      held = null;
      return Effect.forkDetach(focusAfter(next));
    };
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

        const left = yield* passFocusOn(list);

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
          Effect.suspend(() => {
            if (next.ids === ids) {
              return Effect.void;
            }
            const before = ids;
            ({ ids } = next);
            // The browser drops focus from an element that moves in the page.
            if (refocus !== null) {
              cardElement(list, refocus)?.focus();
              refocus = null;
            }
            return left(before, ids);
          })
        ).pipe(Effect.forkScoped);
      })
    )
);
