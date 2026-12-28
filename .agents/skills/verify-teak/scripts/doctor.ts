#!/usr/bin/env bun
/**
 * Read-only health check for verify-teak: is this checkout's running stack
 * worth driving? It checks the recorded stack is alive and ready, the web app
 * sends visitors to sign-in, and the backend's API and health check answer. It
 * never starts, stops or writes anything, and prints the account email but
 * never its password.
 *
 * Usage: bun .agents/skills/verify-teak/scripts/doctor.ts
 * Exits 1 when the stack must not be driven.
 */

import { join } from "node:path";
import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { appUrlOn } from "../../../../packages/shared/web/webRoutes.ts";
import { backendWorkerOrigin } from "../../../../scripts/dev/local-stack/config.ts";
import { startsSignIn } from "../../../../scripts/dev/smoke-web-session.ts";
import { currentStack } from "../../../../scripts/lib/stack-state.ts";

const ROOT = join(import.meta.dir, "../../../..");

type Level = "ok" | "warn" | "fail";
const results: { detail: string; level: Level }[] = [];
const report = (level: Level, detail: string) => {
  results.push({ level, detail });
  console.log(`${{ ok: "✓", warn: "!", fail: "✗" }[level]} ${detail}`);
};

const probe = (
  label: string,
  url: string,
  timeoutMs: number,
  check: (status: number, location: string) => void
) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client.get(url);
    yield* Effect.try(() =>
      check(response.status, response.headers.location ?? "")
    );
  }).pipe(
    Effect.timeout(timeoutMs),
    Effect.catch((error) =>
      Effect.sync(() =>
        report("fail", `${label}: ${url} unreachable (${error.message})`)
      )
    )
  );

const checkWeb = (appUrl: string, authOrigin: string) =>
  probe("web", `${appUrl}/`, 30_000, (status, location) => {
    // No session is sent, so a healthy app sends the page load straight to
    // AuthKit's authorize endpoint, with this app's /callback, or to its own
    // sign-in route.
    if (startsSignIn(status, location, appUrl, authOrigin)) {
      report(
        "ok",
        `web: ${appUrl}/ answered ${status}, redirecting anonymous visitors to sign-in`
      );
    } else {
      report(
        "fail",
        `web: anonymous ${appUrl}/ answered ${status}${location ? ` to ${location}` : ""}, not a redirect to sign-in`
      );
    }
  }).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
  );

const checkWorker = (label: string, url: string) =>
  probe(label, url, 15_000, (status) =>
    report(
      status >= 200 && status < 300 ? "ok" : "fail",
      `${label}: ${url} answered ${status}`
    )
  );

const main = Effect.gen(function* () {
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
  yield* checkWeb(appUrlOn(state.urls.appOrigin), state.urls.emulatorOrigin);
  yield* checkWorker("backend", `${state.urls.apiOrigin}/v1/healthz`);
  yield* checkWorker(
    "backend health",
    `${backendWorkerOrigin(state.ports)}/__health`
  );
});

if (import.meta.main) {
  await Effect.runPromise(main.pipe(Effect.provide(FetchHttpClient.layer)));
  const failed = results.some((result) => result.level === "fail");
  console.log(failed ? "doctor: do not drive this stack" : "doctor: ok");
  process.exit(failed ? 1 : 0);
}
