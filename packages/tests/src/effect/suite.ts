import type { TestOptions } from "e2e";
import { Effect, Layer, ManagedRuntime, type Scope } from "effect";
import type { HttpClient } from "effect/http";
import { type Surface, test } from "../helpers/test";
import { type AccountOptions, TestAccount } from "./account";
import { Emulator } from "./emulator";
import { StackLayer, type TeakStack } from "./stack";
import { as as asKey, V1 } from "./v1";

// Running Effect specs under the e2e runner. Every spec body is an Effect
// run in its own Scope, so what it acquires (cards, accounts, browsers'
// side effects) is released when it ends, pass or fail. The harness
// (stack, emulator, `/v1` client) is built once per worker process; a
// suite's shared account once per spec file, and released after it.

/** What every spec body may use. */
export type Harness = TeakStack | HttpClient.HttpClient | Emulator | V1;

export const HarnessLayer: Layer.Layer<Harness> = Layer.mergeAll(
  Emulator.layer,
  V1.layer
).pipe(Layer.provideMerge(StackLayer));

let harness: ManagedRuntime.ManagedRuntime<Harness, never> | undefined;

// Built on first use, so a hermetic suite that never calls the stack
// never reads its state.
const harnessRuntime = () => {
  harness ??= ManagedRuntime.make(HarnessLayer);
  return harness;
};

/**
 * A spec's typed failure as the Error the runner reports: a refused call
 * names its status and body, which a tagged error's message leaves out.
 */
export const specFailure = (error: unknown): unknown => {
  if (error instanceof Error && error.message) {
    return error;
  }
  const tagged = error as {
    _tag?: string;
    message?: string;
    status?: number;
    text?: string;
  };
  if (tagged._tag === "V1Refused") {
    return new Error(
      `/v1 refused the call: ${tagged.status} ${tagged.text?.slice(0, 1000)}`,
      { cause: error }
    );
  }
  return new Error(
    `${tagged._tag ?? "Failure"}: ${tagged.message || JSON.stringify(error)}`,
    { cause: error }
  );
};

const reported = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.catch(effect, (error) => Effect.die(specFailure(error)));

/** Runs an Effect spec body in its own scope with the harness. */
export const runSpec = <A, E>(
  effect: Effect.Effect<A, E, Harness | Scope.Scope>,
  signal?: AbortSignal
): Promise<A> =>
  harnessRuntime().runPromise(reported(Effect.scoped(effect)), { signal });

type Body<Fixtures, R> =
  | Effect.Effect<unknown, unknown, R>
  | ((fixtures: Fixtures) => Effect.Effect<unknown, unknown, R>);

/**
 * The function e2e registers for `body`. e2e reads which fixtures a test
 * uses from its first parameter's destructuring, so an Effect body asks
 * for none (no browser starts) and a function body for the browser.
 */
const register = <R>(
  body: Body<Surface, R>,
  run: (effect: Effect.Effect<void, unknown, R>) => Promise<void>
) =>
  Effect.isEffect(body)
    ? () => run(Effect.asVoid(body))
    : ({ browser, screen }: Surface) =>
        run(Effect.asVoid(body({ browser, screen })));

type Fixtures = Surface;

/**
 * Registers an e2e test whose body is an Effect (or a function of the
 * test's fixtures answering one), run by {@link runSpec}.
 */
export function effectTest(
  title: string,
  body: Body<Fixtures, Harness | Scope.Scope>
): void;
export function effectTest(
  title: string,
  options: TestOptions,
  body: Body<Fixtures, Harness | Scope.Scope>
): void;
export function effectTest(
  title: string,
  ...args:
    | [Body<Fixtures, Harness | Scope.Scope>]
    | [TestOptions, Body<Fixtures, Harness | Scope.Scope>]
) {
  const [options, body] = args.length === 2 ? args : [{}, args[0]];
  test(title, options, register(body, runSpec));
}

/**
 * Specs that share one account per spec file: made when the file's first
 * test needs it, released after its last. Its tests run as the account's
 * API key unless they sign in otherwise (`as`).
 */
export const withAccount = (label: string, options?: AccountOptions) => {
  let runtime:
    | ManagedRuntime.ManagedRuntime<Harness | TestAccount, never>
    | undefined;
  const current = () => {
    runtime ??= ManagedRuntime.make(
      TestAccount.layer(label, options).pipe(Layer.provideMerge(HarnessLayer))
    );
    return runtime;
  };
  test.afterAll(() => {
    const previous = runtime;
    runtime = undefined;
    return previous?.dispose();
  });
  const run = <A, E>(
    effect: Effect.Effect<A, E, Harness | TestAccount | Scope.Scope>
  ): Promise<A> =>
    current().runPromise(
      Effect.gen(function* () {
        const { apiKey } = yield* TestAccount;
        return yield* effect.pipe(Effect.scoped, asKey(apiKey), reported);
      })
    );
  function accountTest(
    title: string,
    body: Body<Fixtures, Harness | TestAccount | Scope.Scope>
  ): void;
  function accountTest(
    title: string,
    options: TestOptions,
    body: Body<Fixtures, Harness | TestAccount | Scope.Scope>
  ): void;
  function accountTest(
    title: string,
    ...args:
      | [Body<Fixtures, Harness | TestAccount | Scope.Scope>]
      | [TestOptions, Body<Fixtures, Harness | TestAccount | Scope.Scope>]
  ) {
    const [options, body] = args.length === 2 ? args : [{}, args[0]];
    test(title, options, register(body, run));
  }
  return { run, test: accountTest };
};
