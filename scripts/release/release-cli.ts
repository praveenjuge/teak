import {
  Clock,
  Duration,
  Effect,
  FileSystem,
  Result,
  Schedule,
  Schema,
} from "effect";
import { ScriptFailure } from "../lib/runtime.ts";

/** What a check answers when the value isn't acceptable. */
export const invalid = (message: string) =>
  Result.fail(new ScriptFailure({ message }));

export type Checked<A> = Result.Result<A, ScriptFailure>;

export function required(value: unknown, label: string): Checked<string> {
  const normalized = String(value ?? "").trim();
  return normalized ? Result.succeed(normalized) : invalid(`Missing ${label}.`);
}

export function parseArguments(
  args: readonly string[]
): Checked<Record<string, string | undefined>> {
  const values: Record<string, string | undefined> = {};
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!(flag?.startsWith("--") && value !== undefined)) {
      return invalid(`Invalid argument near ${flag ?? "end of command"}.`);
    }
    values[flag.slice(2)] = value;
  }
  return Result.succeed(values);
}

/** A check's answer inside a script, whose failure ends the script. */
export const checked = <A, E extends { readonly message: string }>(
  answer: Result.Result<A, E>
): Effect.Effect<A, ScriptFailure> =>
  Effect.fromResult(answer).pipe(
    Effect.mapError(({ message }) => new ScriptFailure({ message }))
  );

const JsonObject = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
);

export const readJson = <T = Record<string, unknown>>(
  path: string | undefined,
  label: string
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const file = yield* checked(required(path, label));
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
export const githubWorkflowUrl = (value: string | undefined) =>
  Result.flatMap(required(value, "workflow URL"), (given) => {
    const url = URL.parse(given);
    return url?.protocol === "https:" && url.hostname === "github.com"
      ? Result.succeed(url.toString())
      : invalid("Workflow URL must be an https://github.com URL.");
  });

export interface PollWindow<E> {
  readonly attempts?: number;
  readonly interval: Duration.Input;
  readonly onRetry?: (error: E) => Effect.Effect<void>;
  readonly retryOn: (error: E) => boolean;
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
