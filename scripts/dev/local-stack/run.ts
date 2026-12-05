#!/usr/bin/env bun
// The local stack (the WorkOS emulator, the Core Worker and teak-api under
// `wrangler dev`, and the web app), started for this checkout. `bun run dev`
// runs it with `--dev` (kept between runs, with a seeded dev account);
// packages/tests runs the E2E suite against a fresh one.
import { join } from "node:path";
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

export interface LocalStackOptions {
  /** Keep state, use real services where it can, and seed the dev account. */
  dev?: boolean;
  /**
   * Runs once the stack is up, with the environment it runs under; the stack
   * stops when it settles and its result is the exit code. Without it, the
   * stack runs until it exits.
   */
  whileUp?: (env: NodeJS.ProcessEnv) => Promise<number>;
}

/** Starts the stack, runs `whileUp` or waits for it to exit, and stops it. */
export const runLocalStack = async ({
  dev = false,
  whileUp,
}: LocalStackOptions = {}): Promise<number> => {
  const env = process.env;
  const { phase } = currentStack(ROOT);
  if (phase === "ready" || phase === "starting") {
    throw new Error(
      "This checkout's stack is running. Stop it with `bun run dev --stop`, then re-run."
    );
  }

  const prepared = await prepareCheckout(ROOT, false);
  for (const check of prepared.checks) {
    console.log(`${check.ok ? "✓" : "✗"} ${check.id}: ${check.detail ?? ""}`);
  }
  if (!prepared.ok) {
    throw new Error("The pinned runtimes or packages aren't ready; see above");
  }
  const ports = await resolveWorktree(ROOT);
  const identity = dev ? localDevIdentity(ports.namespace) : null;

  const stack = await startStack({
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
  let exitCode = 1;
  try {
    console.log(
      `${dev ? "Local dev" : "E2E"} stack is up: web ${stack.urls.appOrigin}, API ${stack.urls.apiOrigin}, WorkOS emulator ${stack.urls.emulatorOrigin}. Logs: ${STACK_LOG_PATH}`
    );
    if (whileUp) {
      exitCode = await whileUp(env);
    } else {
      await stack.exited;
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(`See ${STACK_LOG_PATH} for the stack output.`);
  } finally {
    await stack.stop();
  }
  return exitCode;
};

if (import.meta.main) {
  process.exit(await runLocalStack({ dev: process.argv.includes("--dev") }));
}
