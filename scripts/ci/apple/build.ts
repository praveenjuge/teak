/**
 * The Apple release's planning steps: the platform matrix, the App Store
 * Connect key, the release checks, the App Store state, the build number,
 * and the state the build job hands to the submit job.
 */
import { Console, Effect, FileSystem, Schedule } from "effect";
import { ScriptFailure } from "../../lib/runtime.ts";
import { nextAppleBuildNumber } from "../../release/apple-build-number.ts";
import { applyLatestReviewVersion } from "../../release/apple-latest-review.ts";
import { attempt } from "../../release/release-cli.ts";
import { assertLockstep } from "../../release/release-version.ts";
import {
  Actions,
  env,
  exec,
  optionalEnv,
  output,
  summary,
} from "../actions.ts";
import {
  currentRun,
  mainState,
  refusal,
  requireSecrets,
} from "../release-assets.ts";
import {
  asc,
  currentPlatform,
  MINIMUM_BUILD_NUMBER,
  matrixFor,
  PROJECT_PATH,
  pick,
  priorManifest,
  ROOT,
  readJsonFile,
  rowsOf,
  temp,
  validateAsc,
} from "./shared.ts";

/** The job matrix for the workflow's platforms input. */
export const plan = Effect.fn("apple.plan")(function* () {
  const platforms = yield* env("PLATFORMS");
  const matrix = matrixFor(platforms);
  if (!matrix) {
    return yield* new ScriptFailure({
      message: `Unknown platforms input: ${platforms}`,
    });
  }
  yield* output({ matrix: JSON.stringify(matrix) });
});

/** Writes the App Store Connect key for asc and points later steps at it. */
export const ascKey = Effect.fn("apple.ascKey")(function* (validate: boolean) {
  yield* requireSecrets("App Store Connect", [
    "ASC_KEY_ID",
    "ASC_ISSUER_ID",
    "APPLE_API_KEY_P8",
  ]);
  const fs = yield* FileSystem.FileSystem;
  const path = yield* temp(`AuthKey_${yield* env("ASC_KEY_ID")}.p8`);
  yield* fs
    .writeFileString(path, yield* env("APPLE_API_KEY_P8"), { mode: 0o600 })
    .pipe(Effect.orDie);
  yield* fs.chmod(path, 0o600).pipe(Effect.orDie);
  yield* Actions.use((actions) =>
    actions.exportEnv({ ASC_PRIVATE_KEY_PATH: path })
  );
  if (validate) {
    yield* validateAsc(path);
  }
});

/**
 * Before a build: the signing and PostHog secrets, every version source at
 * the version, the ref a real release may run from, a non-beta Xcode 27 and
 * the pinned asc.
 */
export const verify = Effect.fn("apple.verify")(function* () {
  yield* requireSecrets("Apple signing", [
    "GITHUB_APPLE_CERTIFICATE_PASSWORD",
    "GITHUB_APPLE_DISTRIBUTION_PRIVATE_KEY_BASE64",
  ]);
  if ((yield* optionalEnv("GITHUB_POSTHOG_PROJECT_TOKEN")) === undefined) {
    return yield* new ScriptFailure({
      message:
        "Missing POSTHOG_PROJECT_TOKEN; the Release build must carry the PostHog project token.",
    });
  }
  if ((yield* optionalEnv("GITHUB_POSTHOG_CLI_API_KEY")) === undefined) {
    yield* Console.log(
      "::warning::POSTHOG_CLI_API_KEY isn't set, so dSYMs won't reach PostHog."
    );
  }
  const version = yield* env("VERSION");
  yield* assertLockstep(ROOT, version).pipe(
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
  if ((yield* optionalEnv("DRY_RUN")) !== "true") {
    yield* releaseRef(version);
  }
  yield* exec(["apps/apple/scripts/select-xcode.sh"], { cwd: ROOT });
  const xcode = (yield* exec(["xcodebuild", "-version"])).trim();
  if (!/^Xcode 27\./.test(xcode)) {
    return yield* new ScriptFailure({
      message: `The release runner must provide a non-beta Xcode 27.x; found: ${xcode}`,
    });
  }
  yield* Console.log(xcode);
  yield* exec(["xcodebuild", "-list", "-project", PROJECT_PATH], {
    cwd: ROOT,
    echo: true,
  });
  yield* validateAsc();
  const expected = yield* env("ASC_VERSION");
  const found = (yield* exec(["asc", "--version"])).trim().split(/\s+/)[0];
  if (found !== expected) {
    return yield* new ScriptFailure({
      message: `asc ${expected} is required; found ${found}.`,
    });
  }
});

/**
 * A real release needs its tag, and runs on that tag or on current main
 * descending from it (a recovery release).
 */
const releaseRef = Effect.fn("apple.releaseRef")(function* (version: string) {
  const tag = `v${version}`;
  const tagCommit = yield* exec(["git", "rev-list", "-n", "1", tag], {
    cwd: ROOT,
    failure: `A real release requires the existing ${tag} tag.`,
  }).pipe(Effect.map((text) => text.trim()));
  const run = yield* currentRun;
  if (run.ref === `refs/tags/${tag}` && tagCommit !== run.sha) {
    return yield* new ScriptFailure({
      message: `${tag} resolved to an unexpected commit.`,
    });
  }
  const main =
    run.ref === "refs/heads/main"
      ? yield* mainState(tagCommit, run.sha)
      : { head: "", containsTag: false };
  const refused = refusal(version, run, false, main);
  if (refused) {
    return yield* new ScriptFailure({ message: refused });
  }
  if (run.ref === "refs/heads/main") {
    yield* summary(
      `- Recovery source: current main ${run.sha} (descends from ${tag} at ${tagCommit})`
    );
  }
});

/**
 * Makes the version the one in review on this platform (cancelling or
 * replacing an older one; a dry run only plans) and says whether to build.
 */
export const state = Effect.fn("apple.state")(function* () {
  const platform = yield* currentPlatform;
  const version = yield* env("VERSION");
  const appId = yield* env("ASC_APP_ID");
  const dryRun = (yield* optionalEnv("DRY_RUN")) === "true";
  const versions = yield* asc([
    "versions",
    "list",
    "--app",
    appId,
    "--platform",
    platform.platform,
    "--paginate",
  ]).pipe(
    Effect.retry({ schedule: Schedule.exponential("10 seconds"), times: 2 })
  );
  const result = yield* applyLatestReviewVersion({
    appId,
    dryRun,
    platform: platform.platform,
    response: versions,
    targetVersion: version,
  }).pipe(
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
  yield* output({
    target_id: result.targetId,
    target_state: result.targetState,
    source_version: result.sourceVersion,
    mutate: String(result.mutate),
  });
  const superseded =
    result.supersededId === ""
      ? "none"
      : `${result.supersededVersion} (${result.supersededState}); cancel=${result.cancelSuperseded}, remove=${result.removeSuperseded}, promote=${result.promoteSuperseded}`;
  yield* summary(
    [
      `### ${platform.label} ${dryRun ? "dry run" : "latest-review release"}`,
      `- Target: ${version} (${result.targetState || "not created"})`,
      `- Superseded: ${superseded}`,
      `- Metadata source: ${result.sourceVersion || `none, first ${platform.label} version on this listing`}`,
    ].join("\n")
  );
});

/**
 * The build number to use: the newest across both platforms plus one, which
 * asc's own next number must not pass, and never below the native app's
 * first build. Answers why not, when it can't.
 */
export const allocateBuildNumber = (
  history: string,
  ascNext: string | undefined,
  label: string
): { number: string } | { problem: string } => {
  const positive = /^[1-9]\d*$/;
  if (!(positive.test(history) && ascNext && positive.test(ascNext))) {
    return {
      problem: `Could not allocate a positive integer ${label} build number (history ${history}, asc ${ascNext || "nothing"}).`,
    };
  }
  if (Number(history) < Number(ascNext)) {
    return {
      problem: `asc next-build-number returned ${ascNext}, above the shared history's ${history}; an upload may be in flight.`,
    };
  }
  if (Number(history) < MINIMUM_BUILD_NUMBER) {
    return {
      problem: `Allocated build ${history} is below ${MINIMUM_BUILD_NUMBER}; App Store Connect history looks incomplete.`,
    };
  }
  return { number: history };
};

/** Whether the release's manifest proves `build` is the one it shipped. */
export const manifestProves = (
  manifest: unknown,
  build: { readonly id: string; readonly number: string }
) =>
  pick(manifest, ["build", "id"]) === build.id &&
  pick(manifest, ["build", "number"]) === build.number &&
  pick(manifest, ["artifact", "sha256"]) !== undefined;

/**
 * Reuses a VALID build of this version that the release's manifest proves,
 * or allocates the next build number.
 */
export const buildNumber = Effect.fn("apple.buildNumber")(function* () {
  const platform = yield* currentPlatform;
  const version = yield* env("VERSION");
  const appId = yield* env("ASC_APP_ID");
  const exact = rowsOf(
    yield* asc([
      "builds",
      "list",
      "--app",
      appId,
      "--platform",
      platform.platform,
      "--version",
      version,
      "--processing-state",
      "VALID",
      "--exclude-expired",
      "--sort=-uploadedDate",
      "--limit",
      "1",
    ])
  )[0];
  const build = {
    id: pick(exact, ["id"]) ?? "",
    number: pick(exact, ["attributes", "version"]) ?? "",
  };
  const manifest = build.id
    ? yield* priorManifest(platform.slug, version)
    : undefined;
  if (manifest !== undefined) {
    if (!manifestProves(manifest, build)) {
      return yield* new ScriptFailure({
        message: `The canonical ${platform.label} manifest does not prove the exact reusable build.`,
      });
    }
    yield* Console.log(
      `Reusing manifest-proven VALID App Store Connect build ${build.id} (${version}/${build.number}).`
    );
    yield* output({
      reuse: "true",
      build_id: build.id,
      build_number: build.number,
    });
    return;
  }
  const everyBuild = (name: string) =>
    asc(["builds", "list", "--app", appId, "--platform", name, "--paginate"]);
  const [ios, mac] = yield* Effect.all([
    everyBuild("IOS"),
    everyBuild("MAC_OS"),
  ]);
  const history = yield* attempt(() => nextAppleBuildNumber(ios, mac));
  const next = yield* asc([
    "builds",
    "next-build-number",
    "--app",
    appId,
    "--platform",
    platform.platform,
  ]);
  const allocated = allocateBuildNumber(
    history,
    pick(
      next,
      ["nextBuildNumber"],
      ["buildNumber"],
      ["data", "nextBuildNumber"]
    ),
    platform.label
  );
  if ("problem" in allocated) {
    return yield* new ScriptFailure({ message: allocated.problem });
  }
  yield* output({
    reuse: "false",
    build_id: "",
    build_number: allocated.number,
  });
});

const STATE_KEYS = [
  ["mutate", "MUTATE"],
  ["reuse", "REUSE"],
  ["build_id", "BUILD_ID"],
  ["build_number", "BUILD_NUMBER"],
  ["source_version", "SOURCE_VERSION"],
  ["target_id", "TARGET_ID"],
  ["target_state", "TARGET_STATE"],
] as const;

/** Writes what the submit job needs to know about this build. */
export const recordState = Effect.fn("apple.recordState")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const dir = yield* temp("apple-state");
  yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.orDie);
  const record: Record<string, string> = {
    version: yield* env("VERSION"),
    platform: yield* env("PLATFORM"),
  };
  for (const [key, name] of STATE_KEYS) {
    record[key] = (yield* optionalEnv(name)) ?? "";
  }
  yield* fs
    .writeFileString(`${dir}/state.json`, `${JSON.stringify(record)}\n`)
    .pipe(Effect.orDie);
});

/** Reads the build job's state for this version and platform as step outputs. */
export const readState = Effect.fn("apple.readState")(function* () {
  const record = yield* readJsonFile(yield* temp("apple-state/state.json"));
  const version = yield* env("VERSION");
  const platform = yield* env("PLATFORM");
  if (
    pick(record, ["version"]) !== version ||
    pick(record, ["platform"]) !== platform
  ) {
    return yield* new ScriptFailure({
      message: `The build state isn't for ${platform} ${version}.`,
    });
  }
  const values: Record<string, string> = {};
  for (const [key] of STATE_KEYS) {
    values[key] = pick(record, [key]) ?? "";
  }
  yield* output(values);
});
