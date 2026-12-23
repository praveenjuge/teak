import { Clock, Effect } from "effect";
import { currentRequest } from "./requestContext";

/**
 * The `Server-Timing` header of an app page: how long the Worker spent on
 * each part before the page's headers left (AuthKit, the session, the
 * page's first queries and each `/v1` read they made, the router's loaders
 * and the page's first render). DevTools shows it under Network > Timing, and
 * the browser hands it to `PerformanceNavigationTiming.serverTiming`, which
 * the grid's first-page event sends to PostHog.
 *
 * A Worker's clock only moves when it waits on I/O, so a part that is pure
 * CPU (most of a render) reads near 0 here; Cloudflare's own
 * `cfWorker` entry on the same header has the wall time.
 */
export class ServerTimings {
  readonly #entries: { name: string; dur: number; desc?: string }[] = [];
  readonly #counts = new Map<string, number>();
  readonly #marks = new Map<string, number>();

  /** `startedAt` (ms) is the `start` mark that `since` measures from. */
  constructor(startedAt: number) {
    this.#marks.set("start", startedAt);
  }

  /** Remembers now (ms) as `name`, for a later `since`. */
  mark(name: string): Effect.Effect<void> {
    return Effect.map(Clock.currentTimeMillis, (now) => {
      this.#marks.set(name, now);
    });
  }

  /** Records the time from the mark `from` until now as `name`. */
  since(name: string, from: string, desc?: string): Effect.Effect<void> {
    return Effect.map(Clock.currentTimeMillis, (now) => {
      const start = this.#marks.get(from);
      if (start !== undefined) {
        this.record(name, now - start, desc);
      }
    });
  }

  /** Adds one part; a name used again gets a number (`api`, `api2`). */
  record(name: string, durationMs: number, desc?: string): void {
    const count = (this.#counts.get(name) ?? 0) + 1;
    this.#counts.set(name, count);
    this.#entries.push({
      name: count === 1 ? name : `${name}${count}`,
      dur: Math.max(0, Math.round(durationMs)),
      ...(desc ? { desc } : {}),
    });
  }

  get entries(): readonly { name: string; dur: number; desc?: string }[] {
    return this.#entries;
  }

  /** The header's value, or undefined when nothing was timed. */
  header(): string | undefined {
    if (this.#entries.length === 0) {
      return;
    }
    return this.#entries
      .map(({ name, dur, desc }) =>
        desc === undefined
          ? `${name};dur=${dur}`
          : `${name};dur=${dur};desc="${quote(desc)}"`
      )
      .join(", ");
  }
}

// A quoted-string may not hold `"` or `\` unescaped, nor control characters.
const isControl = (char: string): boolean => {
  const code = char.charCodeAt(0);
  return code < 0x20 || code === 0x7f;
};

const quote = (text: string): string =>
  Array.from(text.slice(0, 120), (char) => {
    if (isControl(char)) {
      return " ";
    }
    return char === '"' || char === "\\" ? `\\${char}` : char;
  }).join("");

/** This request's timings, none outside one (a test, the browser). */
export const currentTimings = (): ServerTimings | undefined =>
  currentRequest()?.timings;

/**
 * Runs `self` in a span named `web.<name>` and adds its duration to the
 * request's `Server-Timing` as `name`, whether it succeeds or fails.
 * Outside a request it only adds the span.
 */
export const timed =
  (name: string, desc?: string) =>
  <A, E, R>(self: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      const timings = currentTimings();
      const spanned = Effect.withSpan(self, `web.${name}`);
      if (!timings) {
        return spanned;
      }
      return Effect.flatMap(Clock.currentTimeMillis, (start) =>
        spanned.pipe(
          Effect.ensuring(
            Effect.map(Clock.currentTimeMillis, (end) =>
              timings.record(name, end - start, desc)
            )
          )
        )
      );
    });
