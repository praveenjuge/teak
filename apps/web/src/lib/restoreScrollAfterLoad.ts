import { scrollWhenReachable } from "./scrollWhenReachable";

interface HistoryLocation {
  hash: string;
  href: string;
  state: { __TSR_key?: string };
}

interface NavigationEvent {
  fromLocation?: HistoryLocation;
  toLocation: HistoryLocation;
}

export interface ScrollRestoreRouter {
  subscribe: (
    eventType: "onBeforeLoad" | "onRendered",
    listener: (event: NavigationEvent) => void
  ) => () => void;
}

const entryKey = (location: HistoryLocation) =>
  location.state.__TSR_key ?? location.href;

export function restoreScrollAfterLoad(router: ScrollRestoreRouter) {
  const positions = new Map<string, { left: number; top: number }>();
  let stopWaiting: () => void = () => undefined;
  const unsubscribers = [
    router.subscribe("onBeforeLoad", ({ fromLocation }) => {
      stopWaiting();
      if (fromLocation) {
        positions.set(entryKey(fromLocation), {
          left: window.scrollX,
          top: window.scrollY,
        });
      }
    }),
    router.subscribe("onRendered", ({ toLocation }) => {
      stopWaiting();
      const saved = positions.get(entryKey(toLocation));
      if (!saved || toLocation.hash) {
        return;
      }
      stopWaiting = scrollWhenReachable(saved.top, saved.left);
    }),
  ];
  return () => {
    stopWaiting();
    for (const unsubscribe of unsubscribers) {
      unsubscribe();
    }
  };
}
