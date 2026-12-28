import { Effect, Predicate } from "effect";

/** A binding can answer inline or return a thenable. Classify both failure paths identically. */
export const tryCall = <A, E>({
  try: run,
  catch: classify,
}: {
  try: () => A | PromiseLike<A>;
  catch: (cause: unknown) => E;
}): Effect.Effect<A, E> =>
  Effect.try({ try: run, catch: classify }).pipe(
    Effect.flatMap((answer) =>
      Predicate.isPromiseLike(answer)
        ? Effect.tryPromise({
            try: () => answer as PromiseLike<A>,
            catch: classify,
          })
        : Effect.succeed(answer as A)
    )
  );
