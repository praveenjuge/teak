/**
 * How every repo script runs: an Effect program on BunRuntime.runMain.
 *
 *   if (import.meta.main) {
 *     runScript(main(process.argv.slice(2)));
 *   }
 *
 * runMain interrupts the program on SIGINT or SIGTERM, so scopes close and
 * the child process groups they opened are stopped before the script exits
 * (130 after a signal). The program gets the Bun platform services
 * (FileSystem, Path, ChildProcessSpawner, Terminal, Stdio), the crypto services
 * (Digest, SecureRandom, Signature, ...) and a fetch-backed HttpClient.
 *
 * A script ends with a nonzero code by returning it, or by failing with
 * `ScriptFailure`, whose message is printed on its own (no stack). Any other
 * failure or defect is reported in full and exits 1.
 */
import { BunCrypto, BunRuntime, BunServices } from "@effect/platform-bun";
import { Console, Data, Effect, Layer, Runtime } from "effect";
import { FetchHttpClient } from "effect/http";

/**
 * A failure the script has already explained: `message` is all it prints
 * (nothing when empty, for a child process that printed its own).
 */
export class ScriptFailure extends Data.TaggedError("ScriptFailure")<{
  readonly message: string;
  /** The exit code; 1 unless given. */
  readonly code?: number;
}> {}

/** Ends the script with `code` once its message, if any, is printed. */
class ScriptExit extends Data.TaggedError("ScriptExit")<{
  readonly code: number;
}> {
  get [Runtime.errorExitCode](): number {
    return this.code;
  }
  readonly [Runtime.errorReported] = false;
}

/** The services every script gets. */
export const ScriptServices = Layer.mergeAll(
  BunServices.layer,
  BunCrypto.layer,
  FetchHttpClient.layer
);

export type ScriptServices = Layer.Success<typeof ScriptServices>;

/** What a script's program answers: an exit code, or nothing for 0. */
// biome-ignore lint/suspicious/noConfusingVoidType: programs that end in a `yield*` of an Effect<void> answer void.
export type ScriptResult = number | undefined | void;

/**
 * The program as it runs under runMain: `ScriptFailure` printed and turned
 * into its exit code, a returned nonzero code kept as the exit code.
 */
export const asScript = <E, R>(
  program: Effect.Effect<ScriptResult, E, R>
): Effect.Effect<void, Exclude<E, Extract<E, ScriptFailure>> | ScriptExit, R> =>
  program.pipe(
    Effect.catchIf(
      (error): error is Extract<E, ScriptFailure> =>
        error instanceof ScriptFailure,
      (failure) =>
        (failure.message ? Console.error(failure.message) : Effect.void).pipe(
          Effect.as(failure.code ?? 1)
        )
    ),
    Effect.flatMap((code) =>
      typeof code === "number" && code !== 0
        ? Effect.fail(new ScriptExit({ code }))
        : Effect.void
    )
  );

/** Runs a script's main program; see the module comment. */
export const runScript = <E>(
  program: Effect.Effect<ScriptResult, E, ScriptServices>
): void =>
  BunRuntime.runMain(asScript(program).pipe(Effect.provide(ScriptServices)));
