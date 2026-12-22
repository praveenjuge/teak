import { Effect } from "effect";
import { idle } from "./idle";

/**
 * Code the first page doesn't need to paint, but the app soon will: it is
 * kept out of the page's first load and fetched once the browser is idle
 * after hydrating, so the first click or write rarely waits on it. Anything
 * that needs it sooner loads it itself (the same import, so one fetch).
 */
export const warmAfterFirstPaint = idle(1000).pipe(
  Effect.andThen(Effect.tryPromise(() => import("./appApiClient"))),
  Effect.ignore
);
