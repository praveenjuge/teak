import { type LibraryChange, libraryChanges } from "@teak/api/live";
import { Effect, Fiber, Stream } from "effect";
import { Socket } from "effect/socket";
import type { LibraryLiveMessage } from "../types/messages";

/** Someone who wants the library's changes: an open popup. */
export interface LiveListener {
  readonly post: (change: LibraryLiveMessage) => void;
}

export interface LibraryLiveOptions {
  /** The API base, read when the socket opens. */
  readonly apiBase: () => string;
  /** What the background does itself with each change. */
  readonly onChange: (change: LibraryChange) => Effect.Effect<void>;
  readonly runFork: (
    effect: Effect.Effect<unknown, unknown>
  ) => Fiber.Fiber<unknown, unknown>;
  /** The signed-in user's token, read again on every reconnect. */
  readonly token: Effect.Effect<string | null>;
}

/**
 * Keeps the live library socket (`@teak/api/live`) open while anyone
 * listens, and closes it when the last listener leaves. An MV3 worker is
 * shut down when idle, which would drop the socket anyway, so it is only
 * opened while a popup asks for it.
 */
export const makeLibraryLive = (options: LibraryLiveOptions) => {
  const listeners = new Set<LiveListener>();
  let watching: Fiber.Fiber<unknown, unknown> | undefined;

  const watch = Effect.suspend(() =>
    libraryChanges({ apiBase: options.apiBase(), token: options.token }).pipe(
      Stream.runForEach((change) =>
        options.onChange(change).pipe(
          Effect.andThen(
            Effect.sync(() => {
              const message: LibraryLiveMessage = {
                cardIds: [...change.cardIds],
                resync: change.resync,
              };
              for (const listener of listeners) {
                listener.post(message);
              }
            })
          )
        )
      ),
      Effect.provide(Socket.layerWebSocketConstructorGlobal),
      Effect.withSpan("LibraryLive.watch")
    )
  );

  return {
    /** Adds a listener; returns a function that removes it. */
    add: (listener: LiveListener): (() => void) => {
      listeners.add(listener);
      watching ??= options.runFork(watch);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && watching) {
          const fiber = watching;
          watching = undefined;
          options.runFork(Fiber.interrupt(fiber));
        }
      };
    },
    /** Whether the socket's fiber runs. */
    isWatching: () => watching !== undefined,
  };
};
