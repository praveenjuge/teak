import { Cause, Data, Effect, Exit, Scope } from "effect";
import {
  type DependencyList,
  type RefCallback,
  useCallback,
  useEffect,
  useLayoutEffect,
} from "react";
import { whenIdle as idleCallback } from "@/lib/lazyWithPreload";

/**
 * App code never calls `useEffect` or `useLayoutEffect`. Work that lives as long as a component
 * (listeners, timers, syncing something outside React) is an Effect that
 * runs in a Scope: the Scope closes, and its finalizers run, when the
 * component unmounts or its inputs change.
 *
 * - `useScoped` runs an Effect after the component mounts.
 * - `useElementScope` runs an Effect for an element, from a ref callback, so
 *   it starts before paint.
 * - `useScopedLayout` runs an Effect in the commit, before paint, for work
 *   with no element of its own (the tab's title).
 *
 * These hooks are the app's only doors into React's effects, the way
 * `runFork` is an Effect program's door into the outside world.
 */

/** An Effect that may hold resources until its Scope closes. */
export type Scoped = Effect.Effect<unknown, never, Scope.Scope>;

/**
 * Runs `make()` while the component is mounted, and again when `deps`
 * change, like an effect with dependencies. Its Scope closes in the same
 * commit that unmounts the component or changes `deps`, so a finalizer that
 * sends a last edit runs before the next screen's work starts. Failures are
 * logged, never thrown into React.
 */
export function useScoped(make: () => Scoped, deps?: DependencyList): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: deps are the caller's.
  useEffect(() => runInScope(make()), deps);
}

/**
 * Runs `make()` in the commit, before the browser paints, and closes its
 * Scope in the commit that unmounts the component or changes `deps`.
 */
export function useScopedLayout(
  make: () => Scoped,
  deps?: DependencyList
): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: deps are the caller's.
  useLayoutEffect(() => runInScope(make()), deps);
}

/**
 * A ref callback that runs `make(element)` while the element is attached,
 * and again when `deps` change.
 */
export function useElementScope<E extends Element>(
  make: (element: E) => Scoped,
  deps: DependencyList
): RefCallback<E> {
  const scoped = (element: E | null) =>
    element ? runInScope(make(element)) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: deps are the caller's.
  return useCallback(scoped, deps);
}

/** Runs `effect` in a new Scope now; the answer closes that Scope. */
export const runInScope = (effect: Scoped): (() => void) => {
  const scope = Effect.runSync(Scope.make());
  Effect.runFork(
    Scope.provide(effect, scope).pipe(Effect.catchCause(Effect.logWarning))
  );
  return () => {
    Effect.runFork(Scope.close(scope, Exit.void));
  };
};

/**
 * Runs `effect` from an event handler or callback, on its own: it carries
 * on after the component that started it unmounts, as a click's save
 * should. Handle the failures the person should hear about inside `effect`;
 * one left over is logged.
 */
export const fire = <A, E>(effect: Effect.Effect<A, E>): void => {
  Effect.runFork(
    effect.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.void : Effect.logWarning(cause)
      )
    )
  );
};

/** Listens to `type` on `target` until the Scope closes. */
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

/** Runs `f` once, after `millis`, unless the Scope closes first. */
export const after = (
  millis: number,
  f: () => void
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.sleep(millis).pipe(
    Effect.andThen(Effect.sync(f)),
    Effect.forkScoped,
    Effect.asVoid
  );

/** Runs `f` every `millis` until the Scope closes. */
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

/** Runs `f` until the Scope closes, then its cleanup, as a plain resource. */
export const resource = (
  f: () => (() => void) | undefined
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.acquireRelease(Effect.sync(f), (cleanup) =>
    Effect.sync(() => cleanup?.())
  ).pipe(Effect.asVoid);

/**
 * Watches `target` with an IntersectionObserver until the Scope closes.
 * Reports batched into one callback arrive oldest first, so `onEntry` gets
 * the newest: where the target is now.
 */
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

/** Watches `target`'s size until the Scope closes. */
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

/** Watches changes under `target` until the Scope closes. */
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
 * A function that runs `f` once in the next animation frame however often
 * it is called before then. A frame still waiting when the Scope closes is
 * cancelled.
 */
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
export const whenIdle = (
  effect: Effect.Effect<unknown, unknown>
): Effect.Effect<void, never, Scope.Scope> =>
  resource(() => idleCallback(() => Effect.runFork(Effect.ignore(effect))));

/** A promise the app called that rejected, with what it rejected with. */
export class Rejected extends Data.TaggedError("Rejected")<{
  readonly cause: unknown;
}> {}

/** `f()`'s promise as an Effect, failing with `Rejected`. */
export const attempt = <A>(
  f: () => PromiseLike<A>
): Effect.Effect<A, Rejected> =>
  Effect.tryPromise({ try: f, catch: (cause) => new Rejected({ cause }) });
