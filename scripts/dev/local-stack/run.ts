#!/usr/bin/env bun
// The local stack (the WorkOS emulator, the Core Worker under `wrangler
// dev`, and the web app), started for this checkout. `bun run dev`
// runs it with `--dev` (kept between runs, with a seeded dev account);
// packages/tests runs the E2E suite against a fresh one.
import { join } from "node:path";
import { Cause, Console, Effect, Exit, Fiber } from "effect";
import {
  runScript,
  ScriptFailure,
  ScriptServices,
  type ScriptServices as Services,
} from "../../lib/runtime.ts";
import { currentStack } from "../../lib/stack-state.ts";
import { prepareCheckout } from "../../setup/setup.ts";
import { resolveWorktree } from "../worktree-env.ts";
import {
  emulatorDevIdentity,
  localDevIdentity,
  seedLocalDevAccount,
} from "./devAccount.ts";
import { STACK_LOG_PATH, startStack } from "./stack.ts";

const ROOT = join(import.meta.dir, "../../..");

type Env = Record<string, string | undefined>;

export interface LocalStackOptions<E = never, R = never> {
  /** Keep state, use real services where it can, and seed the dev account. */
  dev?: boolean;
  /**
   * Runs once the stack is up, with the environment it runs under; the stack
   * stops when it ends and its result is the exit code. Without it, the
   * stack runs until it exits.
   */
  whileUp?: (env: Env) => Effect.Effect<number, E, R>;
}

const errorMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  return error instanceof Error ? error.message : String(error);
};

/** Starts the stack, runs `whileUp` or waits for it to exit, and stops it. */
export const localStack = <E = never, R = never>({
  dev = false,
  whileUp,
}: LocalStackOptions<E, R> = {}) =>
  Effect.gen(function* () {
    const env: Env = process.env;
    const { phase } = currentStack(ROOT);
    if (phase === "ready" || phase === "starting") {
      return yield* new ScriptFailure({
        message:
          "This checkout's stack is running. Stop it with `bun run dev --stop`, then re-run.",
      });
    }

    const prepared = yield* prepareCheckout(ROOT, false);
    for (const check of prepared.checks) {
      yield* Console.log(
        `${check.ok ? "✓" : "✗"} ${check.id}: ${check.detail ?? ""}`
      );
    }
    if (!prepared.ok) {
      return yield* new ScriptFailure({
        message: "The pinned runtimes or packages aren't ready; see above",
      });
    }
    const ports = yield* resolveWorktree(ROOT);
    const identity = dev ? yield* localDevIdentity(ports.namespace) : null;

    const run = Effect.gen(function* () {
      const stack = yield* startStack({
        echo: false,
        env,
        kind: dev ? "dev" : "e2e",
        ports,
        ...(identity
          ? {
              beforeReady: (urls) => seedLocalDevAccount(urls, identity),
              devIdentity: emulatorDevIdentity(identity),
            }
          : {}),
      });
      yield* Console.log(
        `${dev ? "Local dev" : "E2E"} stack is up: web ${stack.urls.appOrigin}, API ${stack.urls.apiOrigin}, WorkOS emulator ${stack.urls.emulatorOrigin}. Logs: ${STACK_LOG_PATH}`
      );
      if (whileUp) {
        return yield* whileUp(env);
      }
      yield* stack.exited;
      return 1;
    });
    // Closing the scope stops every member and removes the stack's record.
    return yield* run.pipe(
      Effect.scoped,
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.as(
              Console.error(
                `${errorMessage(cause)}\nSee ${STACK_LOG_PATH} for the stack output.`
              ),
              1
            )
      )
    );
  }).pipe(Effect.withSpan("localStack"));

const SIGNAL_CODES = { SIGINT: 130, SIGTERM: 143 } as const;

/**
 * `localStack` for Promise callers (packages/tests' e2e runner): resolves
 * with the exit code. SIGINT or SIGTERM stops the stack first, then resolves
 * with 130 or 143.
 */
export const runLocalStack = (
  options: { dev?: boolean; whileUp?: (env: Env) => Promise<number> } = {}
): Promise<number> => {
  const { whileUp } = options;
  const program: Effect.Effect<number, unknown, Services> = localStack({
    ...(options.dev === undefined ? {} : { dev: options.dev }),
    ...(whileUp
      ? { whileUp: (env: Env) => Effect.promise(() => whileUp(env)) }
      : {}),
  });
  return Effect.runPromise(
    Effect.gen(function* () {
      const fiber = yield* Effect.forkDetach(
        program.pipe(Effect.provide(ScriptServices))
      );
      const runFork = Effect.runForkWith(yield* Effect.context<never>());
      let signalCode: number | undefined;
      const onSignal = (signal: keyof typeof SIGNAL_CODES) => {
        signalCode ??= SIGNAL_CODES[signal];
        runFork(Fiber.interrupt(fiber));
      };
      const exit = yield* Effect.acquireUseRelease(
        Effect.sync(() => {
          process.once("SIGINT", onSignal);
          process.once("SIGTERM", onSignal);
        }),
        () => Fiber.await(fiber),
        () =>
          Effect.sync(() => {
            process.off("SIGINT", onSignal);
            process.off("SIGTERM", onSignal);
          })
      );
      if (signalCode !== undefined) {
        return signalCode;
      }
      if (Exit.isSuccess(exit)) {
        return exit.value;
      }
      yield* Console.error(errorMessage(exit.cause));
      return 1;
    })
  );
};

if (import.meta.main) {
  runScript(localStack({ dev: process.argv.includes("--dev") }));
}
