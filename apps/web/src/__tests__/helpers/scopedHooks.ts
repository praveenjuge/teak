import {
  type DependencyList,
  type RefCallback,
  useCallback,
  useEffect,
  useLayoutEffect,
} from "react";
import { runInScope, type Scoped } from "@/lib/scoped";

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

export function useElementScope<E extends Element>(
  make: (element: E) => Scoped,
  deps: DependencyList
): RefCallback<E> {
  const scoped = (element: E | null) =>
    element ? runInScope(make(element)) : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: deps are the caller's.
  return useCallback(scoped, deps);
}
