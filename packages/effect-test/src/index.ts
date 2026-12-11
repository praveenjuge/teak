/**
 * Effect tests on bun:test, the way @effect/vitest writes them.
 *
 *   import { describe, expect, it, layer } from "@teak/effect-test";
 *
 *   it.effect("retries", () =>
 *     Effect.gen(function* () {
 *       const fiber = yield* Effect.forkChild(program);
 *       yield* TestClock.adjust("1 minute");
 *       expect(yield* Fiber.join(fiber)).toBe("done");
 *     })
 *   );
 *
 * `it.effect` runs the test scoped, with TestClock and TestConsole, so time
 * only moves when the test moves it and console output is captured.
 * `it.live` runs it scoped on the real clock and console. `layer(L)` builds
 * L once for a describe block and closes it after the block's last test.
 * A failed test reports the Effect's pretty-printed cause, typed failures
 * included.
 */
import {
  afterAll,
  beforeAll,
  describe as bunDescribe,
  test as bunTest,
} from "bun:test";
import {
  Cause,
  Console,
  type Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Schedule,
  Scope,
} from "effect";
import { TestClock, TestConsole } from "effect/testing";

export {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
} from "bun:test";
export { TestClock, TestConsole } from "effect/testing";

/** The services `it.effect` provides on top of the test's own. */
export type TestServices = TestClock.TestClock | TestConsole.TestConsole;

/** TestClock (starting at 0) and TestConsole. */
export const TestEnv: Layer.Layer<TestServices> = Layer.mergeAll(
  TestConsole.layer,
  TestClock.layer()
);

/** A test body: an Effect, or a function that returns one. */
export type TestFunction<A, E, R, Args extends unknown[] = []> = (
  ...args: Args
) => Effect.Effect<A, E, R>;

/** A test's timeout in milliseconds, as bun:test takes it. */
export type Timeout = number | { timeout?: number; retry?: number };

class EffectTestFailure extends Error {
  override readonly name = "EffectTestFailure";
}

/**
 * Runs a test's Effect to a Promise. A failure rejects with the first
 * pretty error (bun:test prints its message and stack), with every other
 * error of the cause logged above it.
 */
export const runTest = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.catchCause((cause) => {
        const [first, ...extras] = Cause.prettyErrors(cause);
        // runPromise rejects with the defect itself.
        return Effect.forEach(extras, (extra) => Console.error(extra)).pipe(
          Effect.andThen(
            Effect.die(first ?? new EffectTestFailure(Cause.pretty(cause)))
          )
        );
      })
    )
  );

/** One `it.effect`-style tester: the test fn and its modifiers. */
export interface Tester<R> {
  each: <T>(
    cases: readonly T[]
  ) => <A, E>(
    name: string,
    self: TestFunction<A, E, R | Scope.Scope, [T]>,
    timeout?: Timeout
  ) => void;
  /** Runs only when the condition holds. */
  if: (condition: unknown) => Tester<R>;
  only: Tester<R>;
  skip: Tester<R>;
  /** Skips when the condition holds. */
  skipIf: (condition: unknown) => Tester<R>;
  todo: Tester<R>;
  <A, E>(
    name: string,
    self: TestFunction<A, E, R | Scope.Scope>,
    timeout?: Timeout
  ): void;
}

type BunTest = typeof bunTest;
type BunTestFn = (
  name: string,
  fn: () => Promise<unknown>,
  timeout?: Timeout
) => void;

const makeTester = <R>(
  provide: <A, E>(
    effect: Effect.Effect<A, E, R | Scope.Scope>
  ) => Effect.Effect<A, E>,
  test: BunTest
): Tester<R> => {
  const register =
    (fn: BunTestFn) =>
    <A, E>(
      name: string,
      self: TestFunction<A, E, R | Scope.Scope>,
      timeout?: Timeout
    ) =>
      fn(name, () => runTest(provide(Effect.suspend(self))), timeout);

  const tester = register(test as BunTestFn) as Tester<R>;
  // Bun throws on reading `test.only` in CI, so it's looked up on use.
  Object.defineProperty(tester, "only", {
    configurable: true,
    enumerable: true,
    get: () => register(test.only as BunTestFn) as Tester<R>,
  });
  tester.skip = register(test.skip as BunTestFn) as Tester<R>;
  tester.todo = register(test.todo as BunTestFn) as Tester<R>;
  tester.if = (condition) =>
    register(test.if(Boolean(condition)) as BunTestFn) as Tester<R>;
  tester.skipIf = (condition) =>
    register(test.skipIf(Boolean(condition)) as BunTestFn) as Tester<R>;
  tester.each =
    <T>(cases: readonly T[]) =>
    <A, E>(
      name: string,
      self: TestFunction<A, E, R | Scope.Scope, [T]>,
      timeout?: Timeout
    ) => {
      for (const [index, value] of cases.entries()) {
        test(
          name.replaceAll("%#", String(index)),
          () => runTest(provide(Effect.suspend(() => self(value)))),
          timeout
        );
      }
    };
  return tester;
};

/**
 * Retries a flaky Effect up to 10 times while it keeps failing within
 * `timeout` (default 30 seconds), then dies with the last failure.
 */
export const flakyTest = <A, E, R>(
  self: Effect.Effect<A, E, R>,
  timeout: Duration.Input = Duration.seconds(30)
): Effect.Effect<A, never, R> =>
  self.pipe(
    Effect.sandbox,
    Effect.retry(
      Schedule.recurs(10).pipe(
        Schedule.while((meta) =>
          Effect.succeed(
            Duration.isLessThanOrEqualTo(
              Duration.fromInputUnsafe(meta.elapsed),
              Duration.fromInputUnsafe(timeout)
            )
          )
        )
      )
    ),
    Effect.orDie
  );

export interface Methods<R = never> {
  /** Scoped, with TestClock and TestConsole (and the block's layer). */
  readonly effect: Tester<R>;
  readonly flakyTest: typeof flakyTest;
  /** A nested layer block, built on top of this one. */
  readonly layer: <R2, E2>(
    nested: Layer.Layer<R2, E2, R>,
    options?: LayerOptions
  ) => LayerBlock<R | R2>;
  /** Scoped, on the real clock and console. */
  readonly live: Tester<R>;
}

export interface LayerOptions {
  /** Leave out TestClock and TestConsole, for a block that needs real time. */
  readonly excludeTestServices?: boolean;
}

export interface LayerBlock<R> {
  (f: (it: Methods<R>) => void): void;
  (name: string, f: (it: Methods<R>) => void): void;
}

const plainProvide = <A, E>(
  effect: Effect.Effect<A, E, Scope.Scope>
): Effect.Effect<A, E> => Effect.scoped(effect);

const testEnvProvide = <A, E>(
  effect: Effect.Effect<A, E, Scope.Scope | TestServices>
): Effect.Effect<A, E> => effect.pipe(Effect.scoped, Effect.provide(TestEnv));

const makeLayer =
  <R, E>(layer_: Layer.Layer<R, E>, options?: LayerOptions): LayerBlock<R> =>
  (
    ...args: [string, (it: Methods<R>) => void] | [(it: Methods<R>) => void]
  ) => {
    const withEnv = options?.excludeTestServices
      ? (layer_ as Layer.Layer<R | TestServices, E>)
      : Layer.provideMerge(layer_, TestEnv);
    const body = () => {
      const memoMap = Effect.runSync(Layer.makeMemoMap);
      let context: Context.Context<R | TestServices> | undefined;
      let close: (() => Promise<void>) | undefined;
      beforeAll(() => {
        const scope = Effect.runSync(Scope.make());
        close = () => Effect.runPromise(Scope.close(scope, Exit.void));
        return runTest(
          Layer.buildWithMemoMap(withEnv, memoMap, scope).pipe(
            Effect.flatMap((built) =>
              Effect.sync(() => {
                context = built;
              })
            )
          )
        );
      });
      afterAll(() => close?.());
      const provide = <A, E2>(
        effect: Effect.Effect<A, E2, R | TestServices | Scope.Scope>
      ): Effect.Effect<A, E2> =>
        Effect.suspend(() => {
          if (context === undefined) {
            return Effect.die(
              new Error("the block's layer was not built; beforeAll failed")
            );
          }
          return effect.pipe(Effect.scoped, Effect.provide(context));
        });
      const methods: Methods<R> = {
        effect: makeTester<R | TestServices>(provide, bunTest),
        flakyTest,
        layer: (nested, nestedOptions) =>
          makeLayer(Layer.provideMerge(nested, layer_), {
            excludeTestServices: options?.excludeTestServices,
            ...nestedOptions,
          }),
        live: makeTester<R | TestServices>(provide, bunTest),
      };
      return methods;
    };
    if (args.length === 1) {
      args[0](body());
      return;
    }
    const [name, f] = args;
    bunDescribe(name, () => f(body()));
  };

/** bun:test's `it`, plus `it.effect`, `it.live`, `it.layer`, `it.flakyTest`. */
export const it: BunTest & Methods = Object.assign(
  ((...args: Parameters<BunTest>) => bunTest(...args)) as BunTest,
  bunTest,
  {
    effect: makeTester<TestServices>(testEnvProvide, bunTest),
    flakyTest,
    layer: makeLayer,
    live: makeTester<never>(plainProvide, bunTest),
  }
);

export const test = it;

/** Builds `layer` once for the block's tests; see the module comment. */
export const layer = makeLayer;
