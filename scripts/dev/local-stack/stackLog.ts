import {
  Context,
  Effect,
  FileSystem,
  Layer,
  type Scope,
  Semaphore,
  Stream,
} from "effect";

/**
 * The stack's log (.agents/.state/stack.log): what its builds and long-running
 * members print, in the order they print it. With `echo`, it goes to this
 * process's stdout too.
 */
export class StackLog extends Context.Service<
  StackLog,
  {
    /** Appends text or bytes. */
    readonly write: (chunk: string | Uint8Array) => Effect.Effect<void>;
    /** Appends everything `stream` emits, until it ends or the scope closes. */
    readonly follow: <E>(
      stream: Stream.Stream<Uint8Array, E>
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@teak/scripts/dev/local-stack/StackLog") {
  /** Truncates `path` and logs to it while the layer's scope is open. */
  static readonly layer = (path: string, options?: { echo?: boolean }) =>
    Layer.effect(
      StackLog,
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const file = yield* fs.open(path, { flag: "w" });
        const lock = yield* Semaphore.make(1);
        const encoder = new TextEncoder();
        const write = (chunk: string | Uint8Array) => {
          const bytes =
            typeof chunk === "string" ? encoder.encode(chunk) : chunk;
          return lock
            .withPermits(1)(file.writeAll(bytes))
            .pipe(
              Effect.andThen(
                options?.echo
                  ? Effect.sync(() => process.stdout.write(bytes))
                  : Effect.void
              ),
              Effect.ignore
            );
        };
        return StackLog.of({
          write,
          follow: (stream) =>
            stream.pipe(
              Stream.runForEach(write),
              Effect.ignore,
              Effect.forkScoped,
              Effect.asVoid
            ),
        });
      })
    );

  /** Drops everything, for tests. */
  static readonly discard = Layer.succeed(
    StackLog,
    StackLog.of({
      write: () => Effect.void,
      follow: () => Effect.void,
    })
  );
}
