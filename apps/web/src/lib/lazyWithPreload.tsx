import { Effect } from "effect";
import {
  type ComponentType,
  type LazyExoticComponent,
  lazy,
  type ReactNode,
  Suspense,
  useState,
} from "react";
import { onlineRetry } from "./onlineRetry";

export type PreloadableComponent<P extends object> = LazyExoticComponent<
  ComponentType<P>
> & {
  loaded: () => ComponentType<P> | null;
  preload: () => Promise<unknown>;
};

/**
 * React.lazy keeps a failed load for good, so this load retries instead
 * while the Suspense fallback stays up. A lazy component also suspends on its
 * first render when its code is already here, and React then holds back its
 * content for up to 300 ms: render `loaded()` when it is set.
 */
export function lazyWithPreload<P extends object>(
  load: Effect.Effect<ComponentType<P>, unknown>
): PreloadableComponent<P> {
  let component: ComponentType<P> | null = null;
  let loading: Promise<{ default: ComponentType<P> }> | undefined;
  // React.lazy and a preload share the same in-flight import. A failed
  // preload may be attempted again when the component actually opens.
  const preload = () => {
    loading ??= Effect.runPromise(
      load.pipe(
        Effect.map((loaded) => {
          component = loaded;
          return { default: loaded };
        }),
        Effect.tapError(() =>
          Effect.sync(() => {
            loading = undefined;
          })
        )
      )
    );
    return loading;
  };
  const loadUntilLoaded = () =>
    Effect.runPromise(
      Effect.tryPromise(preload).pipe(Effect.retry(onlineRetry))
    );
  return Object.assign(lazy(loadUntilLoaded), {
    loaded: () => component,
    preload,
  });
}

export function onDemand<P extends { open: boolean }>(
  load: Effect.Effect<ComponentType<P>, unknown>,
  fallback?: (props: P) => ReactNode
) {
  const Lazy = lazyWithPreload(load);
  const pick = () => Lazy.loaded() ?? Lazy;
  // biome-ignore lint/correctness/noComponentHookFactories: onDemand runs once per dialog at module level, so each one keeps a single component.
  function OnDemand(props: P) {
    const [Loaded, setLoaded] = useState<ComponentType<P> | null>(() =>
      props.open ? pick() : null
    );
    if (props.open && !Loaded) {
      setLoaded(pick);
    }
    if (!Loaded) {
      return null;
    }
    return (
      <Suspense fallback={fallback ? fallback(props) : null}>
        <Loaded {...props} />
      </Suspense>
    );
  }
  return Object.assign(OnDemand, { preload: Lazy.preload });
}

// Older Safari has no requestIdleCallback.
export function whenIdle(callback: () => void, timeout = 2000): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(callback, { timeout });
    return () => window.cancelIdleCallback(handle);
  }
  const handle = window.setTimeout(callback, Math.min(timeout, 200));
  return () => window.clearTimeout(handle);
}
