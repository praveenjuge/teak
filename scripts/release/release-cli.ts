import { Clock, Duration, Effect, FileSystem, Schedule, Schema } from "effect";
import { ScriptFailure } from "../lib/runtime.ts";

/** Helpers the release scripts share. */

export function required(value: unknown, label: string): string {
  const normalized = String(value ?? "").trim();
  if (!normalized) {
    throw new Error(`Missing ${label}.`);
  }
  return normalized;
}

/** Parses `--name value` pairs; every flag needs a value. */
export function parseArguments(
  args: readonly string[]
): Record<string, string | undefined> {
  const values: Record<string, string | undefined> = {};
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!(flag?.startsWith("--") && value !== undefined)) {
      throw new Error(`Invalid argument near ${flag ?? "end of command"}.`);
    }
    values[flag.slice(2)] = value;
  }
  return values;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs one of the throwing helpers here; what it throws is a ScriptFailure. */
export const attempt = <A>(run: () => A) =>
  Effect.try({
    try: run,
    catch: (error) => new ScriptFailure({ message: errorMessage(error) }),
  });

const JsonObject = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
);

/**
 * A JSON object file the workflow wrote and passed by flag. Its fields are
 * checked by the script that reads it, so it comes back as `T` unchecked.
 */
export const readJson = <T = Record<string, unknown>>(
  path: string | undefined,
  label: string
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* attempt(() => required(path, label));
    const text = yield* fs.readFileString(file);
    return (yield* Schema.decodeUnknownEffect(JsonObject)(text)) as T;
  }).pipe(
    Effect.mapError(
      (error) =>
        new ScriptFailure({
          message: `Could not read ${label}: ${error.message}`,
        })
    )
  );

/** A GitHub Actions run link, the only URL release issues link to. */
export function githubWorkflowUrl(value: string | undefined): string {
  const url = new URL(required(value, "workflow URL"));
  if (url.protocol !== "https:" || url.hostname !== "github.com") {
    throw new Error("Workflow URL must be an https://github.com URL.");
  }
  return url.toString();
}

export interface PollWindow<E> {
  /** Most attempts, the first one included. */
  readonly attempts?: number;
  /** Pause between attempts, cut short at the deadline. */
  readonly interval: Duration.Input;
  /** Runs before each pause with the failure being retried. */
  readonly onRetry?: (error: E) => Effect.Effect<void>;
  /** Which failures are worth another attempt; any other fails at once. */
  readonly retryOn: (error: E) => boolean;
  /** How long to keep trying, from the first attempt. */
  readonly timeout: Duration.Input;
}

/**
 * Runs `attempt` until it succeeds. A failure `retryOn` accepts is retried
 * after `interval` while attempts and time remain, the last pause ending at
 * the deadline for one final attempt; otherwise the failure is the result.
 * `attempt` receives the time left before the deadline. Release waits use
 * this so each one states its bounds in one place.
 */
export const pollUntil = <A, E, R>(
  attempt: (remaining: Duration.Duration) => Effect.Effect<A, E, R>,
  {
    attempts = Number.POSITIVE_INFINITY,
    interval,
    onRetry,
    retryOn,
    timeout,
  }: PollWindow<E>
): Effect.Effect<A, E, R> =>
  Effect.gen(function* () {
    const deadline =
      (yield* Clock.currentTimeMillis) + Duration.toMillis(timeout);
    const remaining = Effect.map(Clock.currentTimeMillis, (now) =>
      Duration.millis(Math.max(0, deadline - now))
    );
    const schedule = Schedule.spaced(interval).pipe(
      Schedule.modifyDelay(({ duration }) =>
        Effect.map(remaining, (left) => Duration.min(duration, left))
      )
    );
    return yield* remaining.pipe(
      Effect.flatMap(attempt),
      Effect.retry({
        schedule,
        times: Number.isFinite(attempts) ? attempts - 1 : undefined,
        while: (error: E) =>
          retryOn(error)
            ? remaining.pipe(
                Effect.map(Duration.isGreaterThan(Duration.zero)),
                Effect.tap((more) =>
                  more && onRetry ? onRetry(error) : Effect.void
                )
              )
            : Effect.succeed(false),
      })
    );
  });
