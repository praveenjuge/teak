#!/usr/bin/env bun
/**
 * Read-only health check for verify-teak: is this checkout's running stack
 * worth driving? It checks the recorded stack is alive and ready, the web app
 * sends visitors to sign-in, and the backend and the Core Worker answer. It
 * never starts, stops or writes anything, and prints the account email but
 * never its password.
 *
 * Usage: bun .agents/skills/verify-teak/scripts/doctor.ts
 * Exits 1 when the stack must not be driven.
 */

import { join } from "node:path";
import { coreWorkerOrigin } from "../../../../scripts/dev/local-stack/config.ts";
import { startsSignIn } from "../../../../scripts/dev/smoke-web-session.ts";
import { currentStack } from "../../../../scripts/lib/stack-state.ts";

const ROOT = join(import.meta.dir, "../../../..");

type Level = "ok" | "warn" | "fail";
const results: { detail: string; level: Level }[] = [];
const report = (level: Level, detail: string) => {
  results.push({ level, detail });
  console.log(`${{ ok: "✓", warn: "!", fail: "✗" }[level]} ${detail}`);
};

const checkWeb = async (appOrigin: string, authOrigin: string) => {
  try {
    const response = await fetch(`${appOrigin}/`, {
      redirect: "manual",
      signal: AbortSignal.timeout(30_000),
    });
    const location = response.headers.get("location") ?? "";
    // No session is sent, so a healthy app sends the page load straight to
    // AuthKit's authorize endpoint, with this app's /callback, or to its own
    // sign-in route.
    if (startsSignIn(response.status, location, appOrigin, authOrigin)) {
      report(
        "ok",
        `web: ${appOrigin}/ answered ${response.status}, redirecting anonymous visitors to sign-in`
      );
    } else {
      report(
        "fail",
        `web: anonymous ${appOrigin}/ answered ${response.status}${location ? ` to ${location}` : ""}, not a redirect to sign-in`
      );
    }
  } catch (error) {
    report(
      "fail",
      `web: ${appOrigin}/ unreachable (${error instanceof Error ? error.message : String(error)})`
    );
  }
};

/**
 * Whether one of the stack's Workers answers its health route. Both reload
 * this checkout's code on save, so a healthy one is serving this tree.
 */
const checkWorker = async (label: string, url: string) => {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
    report(
      response.ok ? "ok" : "fail",
      `${label}: ${url} answered ${response.status}`
    );
  } catch (error) {
    report(
      "fail",
      `${label}: ${url} unreachable (${error instanceof Error ? error.message : String(error)})`
    );
  }
};

const main = async () => {
  const { phase, state } = currentStack(ROOT);
  if (!state) {
    report("fail", "stack: not running. Start it with `bun run dev --detach`.");
    return;
  }
  if (phase === "gone") {
    report(
      "fail",
      `stack: recorded pid ${state.pid} is gone. Run \`bun run dev --stop\`, then \`bun run dev --detach\`.`
    );
    return;
  }
  if (phase === "starting") {
    report(
      "fail",
      "stack: still starting. Wait for `bun run dev --detach` to return."
    );
    return;
  }
  report(
    "ok",
    `stack: ${state.mode} stack ready at ${state.urls.appOrigin} (pid ${state.pid}, started ${state.startedAt})`
  );
  if (state.account) {
    report(
      "ok",
      `account: ${state.account.email} (password in .agents/.state/stack.json)`
    );
  }
  // The stack signs in through the WorkOS emulator it records.
  await checkWeb(state.urls.appOrigin, state.urls.emulatorOrigin);
  await checkWorker("backend", `${state.urls.apiOrigin}/v1/healthz`);
  await checkWorker("core worker", `${coreWorkerOrigin(state.ports)}/__health`);
};

if (import.meta.main) {
  await main();
  const failed = results.some((result) => result.level === "fail");
  console.log(failed ? "doctor: do not drive this stack" : "doctor: ok");
  process.exit(failed ? 1 : 0);
}
