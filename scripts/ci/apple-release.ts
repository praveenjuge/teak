/**
 * The Apple App Store Release and Apple Release Status workflows' steps
 * (.github/workflows/apple-release.yml, apple-release-status.yml). Each step
 * reads the job's environment (VERSION, PLATFORM, ASC_APP_ID and the earlier
 * steps' outputs the workflow passes) and writes step outputs.
 *
 * Plan and build (scripts/ci/apple/build.ts, sign.ts):
 *   plan             the platform matrix from PLATFORMS
 *   asc-key [--validate]  writes the App Store Connect key for asc
 *   verify           secrets, lockstep versions, the release ref, Xcode, asc
 *   state            makes the version the one in review, or plans it (dry run)
 *   build-number     reuses a manifest-proven build or allocates the next number
 *   signing          certificates from asc in a temporary keychain
 *   profiles         an App Store profile per bundle, installed for Xcode
 *   archive          the Release archive
 *   export           the signed .ipa or .pkg
 *   verify-package   identity, versions, entitlements, profiles, signatures
 *   dsyms            dSYMs to PostHog
 *   handoff          the package and its descriptor for the submit job
 *   record-state     what the submit job needs to know
 *
 * Submit and report (scripts/ci/apple/submit.ts):
 *   read-state, check-handoff, version, age-rating, submit, prove,
 *   failed-jobs, diagnostics
 *   retry            starts the release again when no Mac was free (retry.ts)
 *
 * Status (scripts/ci/apple/status.ts):
 *   status           every pending release's state, issue and the Mac release
 */
import { Effect, type FileSystem, Layer } from "effect";
import type { HttpClient } from "effect/http";
import type { ChildProcessSpawner } from "effect/process";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { Asc } from "../release/apple-latest-review.ts";
import { Gh } from "../release/gh.ts";
import { Actions } from "./actions.ts";
import {
  ascKey,
  buildNumber,
  plan,
  readState,
  recordState,
  state,
  verify,
} from "./apple/build.ts";
import { retry } from "./apple/retry.ts";
import {
  archive,
  dsyms,
  exportPackage,
  handoff,
  profiles,
  signing,
  verifyPackage,
} from "./apple/sign.ts";
import { status } from "./apple/status.ts";
import {
  ageRating,
  appStoreVersion,
  checkHandoff,
  diagnostics,
  failedJobs,
  prove,
  submit,
} from "./apple/submit.ts";

const STEPS = {
  plan,
  verify,
  state,
  "build-number": buildNumber,
  signing,
  profiles,
  archive,
  export: exportPackage,
  "verify-package": verifyPackage,
  dsyms,
  handoff,
  "record-state": recordState,
  "read-state": readState,
  "check-handoff": checkHandoff,
  version: appStoreVersion,
  "age-rating": ageRating,
  submit,
  prove,
  "failed-jobs": failedJobs,
  diagnostics,
  retry,
  status,
} as const;

type Step =
  | Actions
  | Asc
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | Gh
  | HttpClient.HttpClient;

const USAGE = `Usage: bun scripts/ci/apple-release.ts asc-key [--validate] | ${Object.keys(STEPS).join(" | ")}`;

export const main = (args: readonly string[]) =>
  Effect.gen(function* () {
    const [command = "", flag] = args;
    if (command === "asc-key") {
      return yield* ascKey(flag === "--validate");
    }
    if (Object.hasOwn(STEPS, command)) {
      const step: () => Effect.Effect<void, ScriptFailure, Step> =
        STEPS[command as keyof typeof STEPS];
      return yield* step();
    }
    return yield* new ScriptFailure({ message: USAGE });
  }).pipe(Effect.provide(Layer.mergeAll(Actions.layer, Gh.layer, Asc.layer)));

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
