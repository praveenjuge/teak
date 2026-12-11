/**
 * The Apple release's submit steps: the signed package handoff, the App
 * Store version and its review details, the age-rating fields, upload and
 * submission, the proof and manifest, and what a failed run reports.
 */
import { join } from "node:path";
import { Console, Data, Effect, FileSystem } from "effect";
import { runCommand } from "../../dev/proc.ts";
import { ScriptFailure } from "../../lib/runtime.ts";
import {
  createReleaseManifest,
  type ReleaseManifest,
} from "../../release/apple-release-manifest.ts";
import {
  type AscDocument,
  releasePhase,
  verifyReleaseProof,
} from "../../release/apple-release-proof.ts";
import { gh } from "../../release/gh.ts";
import { attempt, pollUntil } from "../../release/release-cli.ts";
import { env, exec, optionalEnv, output, summary } from "../actions.ts";
import { uploadAssets } from "../release-assets.ts";
import {
  asc,
  ascMaybe,
  currentPlatform,
  manifestName,
  parseJson,
  pick,
  priorManifest,
  readJsonFile,
  rowsOf,
  sha256File,
  temp,
  versionState,
} from "./shared.ts";

/** Why a handoff descriptor doesn't describe this package, if it doesn't. */
export const handoffProblem = (
  descriptor: unknown,
  expected: {
    readonly version: string;
    readonly platform: string;
    readonly buildNumber: string;
    readonly fileName: string;
    readonly sha256: string;
  }
) => {
  for (const key of [
    "version",
    "platform",
    "buildNumber",
    "fileName",
  ] as const) {
    if (pick(descriptor, [key]) !== expected[key]) {
      return `The signed package handoff's ${key} isn't ${expected[key]}.`;
    }
  }
  if (pick(descriptor, ["sha256"]) !== expected.sha256) {
    return "Signed package handoff digest mismatch.";
  }
};

/** Checks the downloaded package against the build job's descriptor. */
export const checkHandoff = Effect.fn("apple.checkHandoff")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* currentPlatform;
  const directory = yield* temp("apple-handoff");
  const names = yield* fs
    .readDirectory(directory)
    .pipe(Effect.orElseSucceed(() => [] as string[]));
  const packages = names.filter((name) =>
    name.endsWith(`.${platform.artifact}`)
  );
  const [packageName] = packages;
  if (
    packages.length !== 1 ||
    !packageName ||
    !names.includes("apple-handoff.json")
  ) {
    return yield* new ScriptFailure({
      message: `Expected one signed .${platform.artifact} and its handoff descriptor.`,
    });
  }
  const packagePath = join(directory, packageName);
  const sha256 = yield* sha256File(packagePath);
  const problem = handoffProblem(
    yield* readJsonFile(join(directory, "apple-handoff.json")),
    {
      version: yield* env("VERSION"),
      platform: platform.platform,
      buildNumber: yield* env("BUILD_NUMBER"),
      fileName: packageName,
      sha256,
    }
  );
  if (problem) {
    return yield* new ScriptFailure({ message: problem });
  }
  yield* output({ path: packagePath, sha256 });
});

const REVIEW_FLAGS = [
  ["contactFirstName", "--contact-first-name"],
  ["contactLastName", "--contact-last-name"],
  ["contactEmail", "--contact-email"],
  ["contactPhone", "--contact-phone"],
  ["notes", "--notes"],
] as const;

/**
 * The `asc review details-create` arguments that copy a source version's
 * review details, or why not: demo credentials are never copied.
 */
export const reviewDetailsArgs = (
  source: unknown,
  versionId: string
): { args: string[] } | { problem: string } => {
  if (
    pick(
      source,
      ["data", "attributes", "demoAccountRequired"],
      ["demoAccountRequired"]
    ) === "true"
  ) {
    return {
      problem:
        "Source review details require sensitive demo credentials; refusing to expose or copy them.",
    };
  }
  const args = ["review", "details-create", "--version-id", versionId];
  for (const [field, flag] of REVIEW_FLAGS) {
    const value = pick(source, ["data", "attributes", field], [field]);
    if (value) {
      args.push(flag, value);
    }
  }
  args.push("--demo-account-required=false");
  return { args };
};

const LIVE_STATES = ["READY_FOR_DISTRIBUTION", "READY_FOR_SALE"];

/**
 * Finds or creates the App Store version (released after approval) and
 * carries review details forward from an earlier version when it has none.
 */
export const appStoreVersion = Effect.fn("apple.appStoreVersion")(function* () {
  const platform = yield* currentPlatform;
  const version = yield* env("VERSION");
  const appId = yield* env("ASC_APP_ID");
  const sourceVersion = yield* optionalEnv("SOURCE_VERSION");
  const firstId = (args: readonly string[]) =>
    asc(args).pipe(Effect.map((reply) => pick(rowsOf(reply)[0], ["id"])));
  const listed = (name: string, versionString: string) =>
    firstId([
      "versions",
      "list",
      "--app",
      appId,
      "--platform",
      name,
      "--version",
      versionString,
      "--limit",
      "1",
    ]);

  let versionId = yield* optionalEnv("TARGET_ID");
  if (!versionId) {
    const created = yield* asc([
      "versions",
      "create",
      "--app",
      appId,
      "--version",
      version,
      "--platform",
      platform.platform,
      "--release-type",
      "AFTER_APPROVAL",
      ...(sourceVersion
        ? [
            "--copy-metadata-from",
            sourceVersion,
            "--exclude-fields",
            "whatsNew",
          ]
        : []),
    ]);
    versionId = pick(created, ["data", "id"], ["id"]);
  }
  versionId ??= yield* listed(platform.platform, version);
  if (!versionId) {
    return yield* new ScriptFailure({
      message: `Could not resolve ${platform.label} App Store version ${version}.`,
    });
  }
  yield* asc([
    "versions",
    "update",
    "--version-id",
    versionId,
    "--release-type",
    "AFTER_APPROVAL",
  ]);

  const current = yield* ascMaybe([
    "review",
    "details-for-version",
    "--version-id",
    versionId,
  ]);
  if (current === undefined) {
    const sourceId = sourceVersion
      ? yield* listed(platform.platform, sourceVersion)
      : rowsOf(
          yield* asc([
            "versions",
            "list",
            "--app",
            appId,
            "--platform",
            "IOS",
            "--paginate",
          ])
        )
          .filter((row) => LIVE_STATES.includes(versionState(row) ?? ""))
          .map((row) => pick(row, ["id"]))
          .find(Boolean);
    if (!sourceId) {
      return yield* new ScriptFailure({
        message: "No prior version has review details to carry forward.",
      });
    }
    const copy = reviewDetailsArgs(
      yield* asc(["review", "details-for-version", "--version-id", sourceId]),
      versionId
    );
    if ("problem" in copy) {
      return yield* new ScriptFailure({ message: copy.problem });
    }
    yield* asc(copy.args);
  }
  yield* output({ id: versionId });
  yield* summary(
    `- App Store version: ${versionId} (${platform.label}, AFTER_APPROVAL)`
  );
});

/**
 * The app info whose age rating to complete: iPhone, iPad and Mac share one
 * app info, and while a version is in flight the declaration belongs to the
 * one that isn't live.
 */
export const appInfoId = (infos: unknown) => {
  const rows = rowsOf(infos);
  const inFlight = rows.find(
    (row) =>
      !LIVE_STATES.includes(
        pick(row, ["attributes", "state"], ["attributes", "appStoreState"]) ??
          ""
      )
  );
  return pick(inFlight ?? rows[0], ["id"]);
};

/** Whether the age rating declares no social media. */
export const declaresNoSocialMedia = (rating: unknown) =>
  pick(rating, ["data", "attributes", "socialMedia"]) === "false" &&
  pick(rating, ["data", "attributes", "socialMediaAgeRestricted"]) === "false";

/**
 * Completes Apple's newer social-media age-rating fields without changing
 * the rest of the declaration.
 */
export const ageRating = Effect.fn("apple.ageRating")(function* () {
  const platform = yield* currentPlatform;
  const infoId = appInfoId(
    yield* asc(["apps", "info", "list", "--app", yield* env("ASC_APP_ID")])
  );
  if (!infoId) {
    return yield* new ScriptFailure({ message: "asc listed no app info." });
  }
  const view = asc([
    "age-rating",
    "view",
    "--app-info-id",
    infoId,
    "--fields",
    "socialMedia,socialMediaAgeRestricted",
  ]);
  if (declaresNoSocialMedia(yield* view)) {
    return;
  }
  yield* asc([
    "age-rating",
    "edit",
    "--app-info-id",
    infoId,
    "--social-media",
    "false",
    "--social-media-age-restricted",
    "false",
  ]);
  if (!declaresNoSocialMedia(yield* view)) {
    return yield* new ScriptFailure({
      message: `App Store Connect did not retain the required ${platform.label} social-media age-rating declarations.`,
    });
  }
});

/** Why asc's submit reply isn't a submission of `versionId`, if it isn't. */
export const submitProblem = (
  reply: unknown,
  versionId: string,
  reusedBuildId: string | undefined
) => {
  const buildId = pick(reply, ["buildId"]);
  if (
    !(buildId && pick(reply, ["submissionId"])) ||
    pick(reply, ["versionId"]) !== versionId
  ) {
    return `asc didn't submit version ${versionId}.`;
  }
  if (reusedBuildId !== undefined && buildId !== reusedBuildId) {
    return "The exact reusable App Store build changed unexpectedly.";
  }
};

/**
 * Uploads the package, waits for it to be VALID, attaches it and submits it
 * for review (asc publish); a manifest-proven build is already uploaded, so
 * it only needs review submit.
 */
export const submit = Effect.fn("apple.submit")(function* () {
  const platform = yield* currentPlatform;
  const appId = yield* env("ASC_APP_ID");
  const version = yield* env("VERSION");
  const buildNumber = yield* env("BUILD_NUMBER");
  const versionId = yield* env("VERSION_ID");
  const reuse = (yield* optionalEnv("REUSE")) === "true";
  const reusedBuildId = reuse ? yield* env("EXISTING_BUILD_ID") : undefined;
  const args = reusedBuildId
    ? [
        "review",
        "submit",
        "--app",
        appId,
        "--version-id",
        versionId,
        "--build-id",
        reusedBuildId,
        "--platform",
        platform.platform,
        "--confirm",
      ]
    : [
        "publish",
        "appstore",
        "--app",
        appId,
        `--${platform.artifact}`,
        yield* env("PACKAGE_PATH"),
        "--version",
        version,
        "--build-number",
        buildNumber,
        "--platform",
        platform.platform,
        "--wait",
        "--timeout",
        "60m",
        "--submit",
        "--confirm",
      ];
  // asc's own wait runs up to an hour, past the Asc service's timeout.
  const printed = yield* exec(["asc", ...args, "--output", "json"], {
    timeoutMs: 70 * 60_000,
  });
  const reply = yield* parseJson(printed, "asc");
  const problem = submitProblem(reply, versionId, reusedBuildId);
  if (problem) {
    yield* Console.error(printed);
    return yield* new ScriptFailure({
      message: `${platform.label}: ${problem}`,
    });
  }
  const buildId = pick(reply, ["buildId"]) ?? "";
  const submissionId = pick(reply, ["submissionId"]) ?? "";
  yield* output({ build_id: buildId, submission_id: submissionId });
  yield* summary(
    `- App Store build ${buildId} (${platform.label} ${version}/${buildNumber}) submitted in ${submissionId}`
  );
});

/** The version isn't in review yet. */
class NotInReview extends Data.TaggedError("NotInReview") {}

/**
 * Waits for the version to reach review, proves the exact version, build and
 * submission, and attaches the release manifest to the GitHub Release. A
 * read-only rerun or a reused build proves against the existing manifest.
 */
export const prove = Effect.fn("apple.prove")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* currentPlatform;
  const version = yield* env("VERSION");
  const appId = yield* env("ASC_APP_ID");
  const mutate = (yield* optionalEnv("MUTATE")) === "true";
  const reuse = (yield* optionalEnv("REUSE")) === "true";
  const name = manifestName(platform.slug, version);
  const prior =
    !mutate || reuse ? yield* priorManifest(platform.slug, version) : undefined;
  if ((!mutate || reuse) && prior === undefined) {
    return yield* new ScriptFailure({
      message: mutate
        ? "Reusing an existing Apple build requires its canonical release manifest."
        : `A read-only rerun requires the existing release manifest ${name}.`,
    });
  }
  const ids = mutate
    ? {
        versionId: yield* env("VERSION_ID"),
        buildId: yield* env("BUILD_ID"),
        buildNumber: yield* env("BUILD_NUMBER"),
        submissionId: yield* env("SUBMISSION_ID"),
      }
    : {
        versionId: yield* env("TARGET_ID"),
        buildId: pick(prior, ["build", "id"]) ?? "",
        buildNumber: pick(prior, ["build", "number"]) ?? "",
        submissionId: pick(prior, ["submission", "id"]) ?? "",
      };

  const versionList = yield* pollUntil(
    () =>
      asc([
        "versions",
        "list",
        "--app",
        appId,
        "--platform",
        platform.platform,
        "--version",
        version,
        "--limit",
        "1",
      ]).pipe(
        Effect.flatMap(
          (
            reply
          ): Effect.Effect<
            { reply: Record<string, unknown>; state: string },
            ScriptFailure | NotInReview
          > => {
            const state = versionState(rowsOf(reply)[0]) ?? "";
            const phase = releasePhase(state);
            if (phase === "review") {
              return Effect.succeed({ reply, state });
            }
            return phase === "rejected"
              ? Effect.fail(
                  new ScriptFailure({
                    message: `${platform.label} ${version} entered terminal state ${state}.`,
                  })
                )
              : Effect.fail(new NotInReview());
          }
        )
      ),
    {
      interval: "30 seconds",
      timeout: "20 minutes",
      retryOn: (error) => error._tag === "NotInReview",
    }
  ).pipe(
    Effect.catchTag("NotInReview", () =>
      Effect.fail(
        new ScriptFailure({
          message: `Timed out waiting for ${platform.label} ${version} to reach WAITING_FOR_REVIEW.`,
        })
      )
    )
  );

  const views = yield* Effect.all({
    versionView: asc([
      "versions",
      "view",
      "--version-id",
      ids.versionId,
      "--include-build",
    ]),
    build: asc(["builds", "info", "--build-id", ids.buildId]),
    submission: asc([
      "review",
      "submissions-get",
      "--id",
      ids.submissionId,
      "--include",
      "appStoreVersionForReview",
    ]),
  });
  const proof = yield* attempt(() =>
    verifyReleaseProof({
      versionList: versionList.reply as AscDocument,
      versionView: views.versionView as AscDocument,
      build: views.build as AscDocument,
      submission: views.submission as AscDocument,
      expected: { version, platform: platform.platform, ...ids },
    })
  );
  const tag = `v${version}`;
  const sourceSha = yield* env("GITHUB_SHA");
  const artifactSha = prior === undefined ? yield* env("PACKAGE_SHA") : "";
  const ascVersion = yield* env("ASC_VERSION");
  const workflow = `${yield* env("GITHUB_SERVER_URL")}/${yield* env("GITHUB_REPOSITORY")}/actions/runs/${yield* env("GITHUB_RUN_ID")}`;
  const manifest = yield* attempt(() =>
    createReleaseManifest({
      proof,
      prior: prior as Partial<ReleaseManifest> | undefined,
      context: {
        tag,
        sourceSha,
        appId,
        artifactName: `Teak-${version}-${platform.slug}.${platform.artifact}`,
        artifactSha,
        ascVersion,
        workflow,
        generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      },
    })
  );
  const path = yield* temp(name);
  yield* fs
    .writeFileString(path, `${JSON.stringify(manifest, null, 2)}\n`, {
      mode: 0o600,
    })
    .pipe(Effect.orDie);
  // Version Tag creates the release with the tag.
  yield* uploadAssets([path], tag);
  yield* summary(
    [
      `- Review submission: ${ids.submissionId}`,
      `- Final ${platform.label} state: ${versionList.state}`,
      "- Release: automatic after approval",
      `- Manifest: ${name}`,
    ].join("\n")
  );
});

/** The job names that failed in this run, from the Actions API. */
export const failedJobs = Effect.fn("apple.failedJobs")(function* () {
  const platform = yield* currentPlatform;
  const names = (yield* gh([
    "api",
    `repos/${yield* env("GITHUB_REPOSITORY")}/actions/runs/${yield* env("GITHUB_RUN_ID")}/jobs`,
    "--paginate",
    "--jq",
    '.jobs[] | select(.conclusion == "failure") | .name',
  ]).pipe(
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  ))
    .split("\n")
    .map((line) => line.trim());
  const failed =
    names.includes(`Build ${platform.label}`) ||
    names.includes(`Submit ${platform.label}`);
  if (!failed) {
    yield* Console.log(`No ${platform.label} job failed in this run.`);
  }
  yield* output({ failed: String(failed) });
});

/** asc's status and review doctor, saved for the release issue (redacted there). */
export const diagnostics = Effect.fn("apple.diagnostics")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* currentPlatform;
  const appId = yield* env("ASC_APP_ID");
  const save = (args: readonly string[], file: string) =>
    runCommand(["asc", ...args], { timeoutMs: 5 * 60_000 }).pipe(
      Effect.map((result) => `${result.stdout}${result.stderr}`),
      Effect.orElseSucceed((): string => ""),
      Effect.flatMap((text) =>
        temp(file).pipe(
          Effect.flatMap((path) =>
            fs.writeFileString(path, text).pipe(Effect.orDie)
          )
        )
      )
    );
  yield* save(["status", "--app", appId], `apple-${platform.slug}-status.txt`);
  yield* save(
    [
      "review",
      "doctor",
      "--app",
      appId,
      "--version",
      yield* env("VERSION"),
      "--platform",
      platform.platform,
    ],
    `apple-${platform.slug}-doctor.txt`
  );
});
