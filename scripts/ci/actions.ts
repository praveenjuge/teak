/**
 * What the GitHub workflows' Effect scripts share: step outputs and the job
 * summary (the `Actions` service), and running git and other commands with
 * their failure as a ScriptFailure. Off GitHub (or in a test) outputs and
 * the summary print to the console instead, so a CI script can run locally.
 */
import {
  Config,
  Console,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
} from "effect";
import { runCommand } from "../dev/proc.ts";
import { ScriptFailure } from "../lib/runtime.ts";

/** A workflow step's outputs and its job summary. */
export class Actions extends Context.Service<
  Actions,
  {
    /** Sets step outputs (`steps.<id>.outputs.<name>`). */
    readonly output: (values: Record<string, string>) => Effect.Effect<void>;
    /** Appends Markdown to the job summary. */
    readonly summary: (markdown: string) => Effect.Effect<void>;
  }
>()("@teak/scripts/ci/Actions") {
  /** $GITHUB_OUTPUT and $GITHUB_STEP_SUMMARY, or the console without them. */
  static readonly layer = Layer.effect(
    Actions,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const outputFile = yield* optionalEnv("GITHUB_OUTPUT").pipe(
        Effect.map(Option.fromNullishOr)
      );
      const summaryFile = yield* optionalEnv("GITHUB_STEP_SUMMARY").pipe(
        Effect.map(Option.fromNullishOr)
      );
      const append = (
        file: Option.Option<string>,
        text: string,
        label: string
      ) =>
        Option.match(file, {
          onNone: () => Console.log(`${label}${text.trimEnd()}`),
          onSome: (path) =>
            fs.writeFileString(path, text, { flag: "a" }).pipe(Effect.orDie),
        });
      return {
        output: (values) =>
          append(
            outputFile,
            Object.entries(values)
              .map(([name, value]) => outputLine(name, value))
              .join(""),
            "[output] "
          ),
        summary: (markdown) =>
          append(summaryFile, `${markdown.trimEnd()}\n`, "[summary] "),
      };
    })
  );

  /** Collects outputs and summary lines in memory, for tests. */
  static readonly memory = (into: {
    outputs: Record<string, string>;
    summary: string[];
  }) =>
    Layer.succeed(Actions, {
      output: (values) =>
        Effect.sync(() => {
          Object.assign(into.outputs, values);
        }),
      summary: (markdown) =>
        Effect.sync(() => {
          into.summary.push(markdown);
        }),
    });
}

/** One output in $GITHUB_OUTPUT's format; a multiline value gets a heredoc. */
export const outputLine = (name: string, value: string): string => {
  if (!value.includes("\n")) {
    return `${name}=${value}\n`;
  }
  let delimiter = "TEAK_EOF";
  while (value.includes(delimiter)) {
    delimiter += "_";
  }
  return `${name}<<${delimiter}\n${value}\n${delimiter}\n`;
};

/** Sets step outputs. */
export const output = (values: Record<string, string>) =>
  Actions.use((actions) => actions.output(values));

/** Appends Markdown to the job summary. */
export const summary = (markdown: string) =>
  Actions.use((actions) => actions.summary(markdown));

/** A required environment variable the workflow passes, as a ScriptFailure when missing. */
export const env = (name: string) =>
  Config.NonEmptyString(name).pipe(
    Effect.mapError(() => new ScriptFailure({ message: `${name} is not set.` }))
  );

/** An optional environment variable; empty counts as unset. */
export const optionalEnv = (name: string) =>
  Config.option(Config.NonEmptyString(name)).pipe(
    Effect.map(Option.getOrUndefined),
    Effect.orElseSucceed(() => undefined)
  );

/**
 * Runs a command and answers its stdout; a nonzero exit fails with its
 * stderr (or `failure` when given) as a ScriptFailure.
 */
export const exec = Effect.fn("ci.exec")(function* (
  command: readonly string[],
  options?: {
    readonly cwd?: string;
    /** Print what the command wrote once it ends, for the job log. */
    readonly echo?: boolean;
    readonly env?: Record<string, string | undefined>;
    readonly failure?: string;
    readonly stdin?: string;
    readonly timeoutMs?: number;
  }
) {
  const result = yield* runCommand(command, {
    cwd: options?.cwd,
    env:
      options?.env === undefined
        ? undefined
        : { ...process.env, ...options.env },
    stdin: options?.stdin,
    timeoutMs: options?.timeoutMs ?? 600_000,
  }).pipe(
    Effect.mapError(
      (error) =>
        new ScriptFailure({
          message: `${command[0]} couldn't start: ${error.message}`,
        })
    )
  );
  if (options?.echo) {
    yield* Console.log(`${result.stdout}${result.stderr}`.trimEnd());
  }
  if (result.exitCode !== 0) {
    return yield* new ScriptFailure({
      message:
        options?.failure ??
        `${command.slice(0, 3).join(" ")} failed (exit ${result.exitCode}): ${result.stderr.trim() || result.stdout.trim()}`,
    });
  }
  return result.stdout;
});

/** Like `exec`, but answers whether it exited 0 instead of failing. */
export const succeeds = (
  command: readonly string[],
  options?: { readonly cwd?: string }
) =>
  runCommand(command, { cwd: options?.cwd, timeoutMs: 120_000 }).pipe(
    Effect.map((result) => result.exitCode === 0),
    Effect.orElseSucceed(() => false)
  );
