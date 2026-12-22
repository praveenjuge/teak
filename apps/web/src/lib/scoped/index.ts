import { Cause, Data, Effect, Exit, Scope } from "effect";
import { idle } from "@/lib/idle";

/**
 * Work that lives as long as something else (listeners, timers, syncing the
 * page outside a view) is an Effect in a Scope: closing the Scope runs its
 * finalizers. These are the ones the app shares.
 */

export type Scoped = Effect.Effect<unknown, never, Scope.Scope>;

export const runInScope = (effect: Scoped): (() => void) => {
  const scope = Effect.runSync(Scope.make());
  Effect.runFork(
    Scope.provide(effect, scope).pipe(Effect.catchCause(Effect.logWarning))
  );
  return () => {
    Effect.runFork(Scope.close(scope, Exit.void));
  };
};

export const fire = <A, E>(effect: Effect.Effect<A, E>): void => {
  Effect.runFork(
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logWarning(cause)
      )
    )
  );
};

export const listen = <T extends EventTarget, Ev extends Event = Event>(
  target: T,
  type: string,
  handler: (event: Ev) => void,
  options?: AddEventListenerOptions
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listener = handler as EventListener;
      target.addEventListener(type, listener, options);
      return listener;
    }),
    (listener) =>
      Effect.sync(() => target.removeEventListener(type, listener, options))
  ).pipe(Effect.asVoid);

/** Waits for one event of `target`. Interrupting it stops listening. */
export const heard = (target: EventTarget, type: string): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    const done = () => resume(Effect.void);
    target.addEventListener(type, done, { once: true });
    return Effect.sync(() => target.removeEventListener(type, done));
  });

export const after = (
  millis: number,
  f: () => void
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.sleep(millis).pipe(
    Effect.andThen(Effect.sync(f)),
    Effect.forkScoped,
    Effect.asVoid
  );

export const every = (
  millis: number,
  f: () => void
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.sleep(millis).pipe(
    Effect.andThen(Effect.sync(f)),
    Effect.forever,
    Effect.forkScoped,
    Effect.asVoid
  );

export const resource = (
  f: () => (() => void) | undefined
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(Effect.sync(f), (cleanup) =>
    Effect.sync(() => cleanup?.())
  ).pipe(Effect.asVoid);

export const observeIntersection = (
  target: Element,
  onEntry: (entry: IntersectionObserverEntry) => void,
  options?: IntersectionObserverInit
): Effect.Effect<void, never, Scope.Scope> =>
  typeof IntersectionObserver === "undefined"
    ? Effect.void
    : observing(
        () =>
          new IntersectionObserver((entries) => {
            const entry = entries.at(-1);
            if (entry) {
              onEntry(entry);
            }
          }, options),
        (observer) => observer.observe(target)
      );

export const observeResize = (
  target: Element,
  onResize: (entry: ResizeObserverEntry) => void,
  options?: ResizeObserverOptions
): Effect.Effect<void, never, Scope.Scope> =>
  typeof ResizeObserver === "undefined"
    ? Effect.void
    : observing(
        () =>
          new ResizeObserver((entries) => {
            const entry = entries.at(-1);
            if (entry) {
              onResize(entry);
            }
          }),
        (observer) => observer.observe(target, options)
      );

export const observeMutations = (
  target: Node,
  onChange: (records: MutationRecord[]) => void,
  options: MutationObserverInit
): Effect.Effect<void, never, Scope.Scope> =>
  observing(
    () => new MutationObserver(onChange),
    (observer) => observer.observe(target, options)
  );

const observing = <O extends { disconnect: () => void }>(
  make: () => O,
  start: (observer: O) => void
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const observer = make();
      start(observer);
      return observer;
    }),
    (observer) => Effect.sync(() => observer.disconnect())
  ).pipe(Effect.asVoid);

/**
 * Waits until the browser has painted what is on the page now: the next
 * animation frame runs before that paint, and a timer set in it runs after.
 */
export const afterPaint: Effect.Effect<void> = Effect.callback<void>(
  (resume) => {
    const frame = window.requestAnimationFrame(() => resume(Effect.void));
    return Effect.sync(() => window.cancelAnimationFrame(frame));
  }
).pipe(Effect.andThen(Effect.sleep(1)));

export const inNextFrame = (
  f: () => void
): Effect.Effect<() => void, never, Scope.Scope> =>
  Effect.gen(function* () {
    let frame = 0;
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (frame) {
          window.cancelAnimationFrame(frame);
        }
      })
    );
    return () => {
      if (!frame) {
        frame = window.requestAnimationFrame(() => {
          frame = 0;
          f();
        });
      }
    };
  });

/**
 * Runs `effect` when the browser is next idle, failures ignored, unless the
 * Scope closes first.
 */
export const whenIdle = <R>(
  effect: Effect.Effect<unknown, unknown, R>
): Effect.Effect<void, never, R | Scope.Scope> =>
  idle().pipe(
    Effect.andThen(Effect.ignore(effect)),
    Effect.forkScoped,
    Effect.asVoid
  );

export class Rejected extends Data.TaggedError("Rejected")<{
  readonly cause: unknown;
}> {}

export const attempt = <A>(
  f: () => PromiseLike<A>
): Effect.Effect<A, Rejected> =>
  Effect.tryPromise({ try: f, catch: (cause) => new Rejected({ cause }) });
