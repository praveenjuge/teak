import { Cause, Effect, Exit, References, Result } from "effect";

// One vault transaction around an Effect. SQLite commits what the callback of
// `transactionSync` did unless that callback throws, so the work runs to its
// end inside the callback, and an exit that isn't a success is thrown there:
// that is what undoes its writes.

/** Runs `fn` in one SQLite transaction, undone when `fn` throws. */
export type TransactionSync = <T>(fn: () => T) => T;

/** Thrown inside the callback to undo it; the exit says why. */
class Undo extends Error {
  override readonly name = "Undo";
}

/**
 * `work` in one transaction (nested in one: a savepoint). It commits only if
 * `work` succeeds: a failure, a defect or an interruption undoes every write
 * and is this Effect's own exit. Work that waits for something outside the
 * vault can't finish inside the transaction: it is stopped, undone, and dies
 * with `AsyncFiberError`.
 */
export const transact = <A, E>(
  transactionSync: TransactionSync,
  work: Effect.Effect<A, E>
): Effect.Effect<A, E> =>
  Effect.contextWith((context) =>
    Effect.suspend(() => {
      // As many steps as the work takes run without handing over to another
      // request, and a statement is no span of its own.
      const whole = work.pipe(
        Effect.provideService(References.PreventSchedulerYield, true),
        Effect.provideService(References.TracerEnabled, false)
      );
      let exit: Exit.Exit<A, E> | undefined;
      const committed = Result.try(() =>
        transactionSync(() => {
          exit = Effect.runSyncExitWith(context)(whole);
          if (Exit.isFailure(exit)) {
            stopWaiting(exit.cause);
            throw new Undo();
          }
        })
      );
      if (exit && (Exit.isFailure(exit) || Result.isSuccess(committed))) {
        return exit;
      }
      // SQLite itself couldn't open or commit the transaction.
      return Effect.die(
        Result.isFailure(committed) ? committed.failure : new Undo()
      );
    })
  );

/** Stops a fiber left waiting, so it can't write after its transaction. */
const stopWaiting = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  if (Cause.isAsyncFiberError(error)) {
    error.fiber.interruptUnsafe();
  }
};
