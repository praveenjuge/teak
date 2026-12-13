import { Context, Data, Effect, Layer, Schema } from "effect";
import { ChildProcessSpawner } from "effect/process";
import { runCommand } from "../dev/proc.ts";

export interface GhAnswer {
  readonly status: number;
  readonly stderr: string;
  readonly stdout: string;
}

export class GhFailed extends Data.TaggedError("GhFailed")<{
  readonly message: string;
}> {}

export class Gh extends Context.Service<
  Gh,
  { readonly run: (args: readonly string[]) => Effect.Effect<GhAnswer> }
>()("@teak/scripts/release/Gh") {
  /** `gh` on PATH; a `gh` that can't start answers status 127. */
  static readonly layer = Layer.effect(
    Gh,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      return {
        run: (args) =>
          runCommand(["gh", ...args], { timeoutMs: 60_000 }).pipe(
            Effect.map(({ exitCode, stderr, stdout }) => ({
              status: exitCode,
              stderr,
              stdout,
            })),
            Effect.catch((error) =>
              Effect.succeed({ status: 127, stderr: error.message, stdout: "" })
            ),
            Effect.provideService(
              ChildProcessSpawner.ChildProcessSpawner,
              spawner
            )
          ),
      };
    })
  );
}

/** Runs `gh`; answers its stdout, or fails with its stderr. */
export const gh = Effect.fnUntraced(function* (args: readonly string[]) {
  const answer = yield* (yield* Gh).run(args);
  if (answer.status !== 0) {
    return yield* new GhFailed({
      message: answer.stderr.trim() || `gh ${args[0]} failed.`,
    });
  }
  return answer.stdout;
});

export const ghJson = <A>(
  args: readonly string[],
  schema: Schema.Decoder<A>,
  fallback: string
) =>
  gh(args).pipe(
    Effect.flatMap((stdout) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(
        stdout.trim() || fallback
      ).pipe(
        Effect.mapError(
          (error) =>
            new GhFailed({
              message: `gh ${args.slice(0, 2).join(" ")} answered unexpected JSON: ${error.message}`,
            })
        )
      )
    )
  );

export const ReleaseIssue = Schema.Struct({
  body: Schema.optional(Schema.String),
  number: Schema.optional(Schema.Number),
  state: Schema.optional(Schema.String),
  title: Schema.String,
  url: Schema.optional(Schema.String),
});

export type ReleaseIssue = typeof ReleaseIssue.Type;

export const ReleaseIssues = Schema.Array(ReleaseIssue);
