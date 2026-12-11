/**
 * The Android Release workflow's steps (.github/workflows/android-release.yml):
 *
 *   resolve         the version, its version code and tag, and whether the run
 *                   is a dry run; a real release runs only from its tag or
 *                   from current main that contains it
 *   check           whether the tag's release already has the bundle (each
 *                   tag builds once: PostHog has that bundle's mapping)
 *   secrets         the build's secrets are set
 *   restore-key     writes the upload keystore for Gradle
 *   gradle          lint, unit tests and the signed release bundle, which
 *                   must upload its R8 mapping to PostHog
 *   verify          the bundle's signature, version code and PostHog map ID,
 *                   then copies it and its mapping for the release
 *   upload <dir>    attaches them to the tag's GitHub Release
 *   play-secret     the Play service account is set
 *   download        fetches the release's bundle for Play and checks its key
 *   attach-proof    uploads Play's proof and closes any release issue
 */
import { join } from "node:path";
import { Console, Effect, FileSystem, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { Gh, gh } from "../release/gh.ts";
import { releaseVersion } from "../release/release-version.ts";
import {
  Actions,
  env,
  exec,
  execStreaming,
  optionalEnv,
  output,
  summary,
} from "./actions.ts";
import {
  releaseAssets,
  requireSecrets,
  uploadAssets,
} from "./release-assets.ts";

const ROOT = join(import.meta.dir, "../..");
const ANDROID = join(ROOT, "apps/android");
const BUNDLE = join(
  ANDROID,
  "app/build/outputs/bundle/release/app-release.aab"
);
const MAPPING = join(ANDROID, "app/build/outputs/mapping/release/mapping.txt");
const SETUP = 'See "Android one-time setup" in .agents/runbooks/releases.md.';
/** The upload certificate in "Android one-time setup"; Play rejects any other. */
export const UPLOAD_CERT_SHA256 =
  "5C:3E:DD:C4:BE:80:5D:6F:F6:CC:7E:38:A2:92:6A:AD:9E:55:86:10:A3:5E:18:ED:F6:A3:B8:47:93:1D:1C:11";

export const bundleName = (version: string) => `teak-android-${version}.aab`;
export const mappingName = (version: string) =>
  `teak-android-${version}-mapping.txt`;

/** Play's version code for a version: 1.2.3 is 1002003. */
export const versionCode = (version: string) => {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map(Number);
  return major * 1_000_000 + minor * 1000 + patch;
};

export interface RunRef {
  readonly ref: string;
  readonly refName: string;
  readonly refType: string;
  readonly sha: string;
}

/**
 * Why a run may not release `version` for real, or undefined when it may: a
 * tag must be the version's, and a dispatch must run on its tag or on current
 * main containing it.
 */
export const refusal = (
  version: string,
  run: RunRef,
  dryRun: boolean,
  main: { readonly head: string; readonly containsTag: boolean }
): string | undefined => {
  const tag = `v${version}`;
  if (run.refType === "tag" && run.refName !== tag) {
    return `Tag ${run.refName} does not match version ${version}.`;
  }
  if (dryRun || run.ref === `refs/tags/${tag}`) {
    return;
  }
  if (run.ref === "refs/heads/main") {
    return run.sha === main.head && main.containsTag
      ? undefined
      : `A real release from main must run on current main, which must contain ${tag}.`;
  }
  return `A real release may run only from ${tag} or current main, not ${run.ref}.`;
};

const Manifest = Schema.fromJsonString(
  Schema.Struct({ version: Schema.String })
);

const resolve = Effect.fn("androidRelease.resolve")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const version =
    (yield* optionalEnv("INPUT_VERSION")) ??
    (yield* Schema.decodeUnknownEffect(Manifest)(
      yield* fs.readFileString(join(ROOT, "package.json"))
    ).pipe(Effect.orDie)).version;
  yield* Effect.fromResult(releaseVersion(version)).pipe(
    Effect.mapError(
      () =>
        new ScriptFailure({
          message: `Expected a version like 1.0.93, not ${version}.`,
        })
    )
  );
  const tag = `v${version}`;
  const tagCommit = yield* exec(["git", "rev-list", "-n", "1", tag], {
    cwd: ROOT,
    failure: `The ${tag} tag doesn't exist.`,
  }).pipe(Effect.map((text) => text.trim()));
  const run: RunRef = {
    ref: yield* env("GITHUB_REF"),
    refName: yield* env("GITHUB_REF_NAME"),
    refType: yield* env("GITHUB_REF_TYPE"),
    sha: yield* env("GITHUB_SHA"),
  };
  const dryRun =
    run.refType !== "tag" && (yield* optionalEnv("INPUT_DRY_RUN")) === "true";
  const main =
    run.ref === "refs/heads/main" && !dryRun
      ? {
          head: (yield* exec(["git", "rev-parse", "origin/main"], {
            cwd: ROOT,
          })).trim(),
          containsTag: yield* exec(
            ["git", "merge-base", "--is-ancestor", tagCommit, run.sha],
            { cwd: ROOT }
          ).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false)
          ),
        }
      : { head: "", containsTag: false };
  const refused = refusal(version, run, dryRun, main);
  if (refused) {
    return yield* new ScriptFailure({ message: refused });
  }
  yield* output({
    version,
    version_code: String(versionCode(version)),
    tag,
    dry_run: String(dryRun),
  });
});

const check = Effect.fn("androidRelease.check")(function* () {
  const tag = yield* env("TAG_NAME");
  const expected = bundleName(yield* env("VERSION"));
  const done = (yield* releaseAssets(
    yield* env("GITHUB_REPOSITORY"),
    tag
  )).includes(expected);
  if (done) {
    yield* Console.log(
      `Release ${tag} already has ${expected}; skipping the Android build.`
    );
  }
  yield* output({ should_run: String(!done) });
});

const restoreKey = Effect.fn("androidRelease.restoreKey")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const keystore = join(yield* env("RUNNER_TEMP"), "teak-upload.jks");
  const encoded = yield* env("ANDROID_UPLOAD_KEYSTORE_BASE64");
  yield* fs.writeFile(keystore, Buffer.from(encoded, "base64"), {
    mode: 0o600,
  });
  yield* Actions.use((actions) =>
    actions.exportEnv({ TEAK_UPLOAD_KEYSTORE: keystore })
  );
});

// The PostHog Gradle plugin uploads the R8 mapping as part of the release
// bundle, tagged with the map ID the bundle carries.
const gradle = Effect.fn("androidRelease.gradle")(function* () {
  const log = yield* execStreaming(
    [
      "./gradlew",
      "clean",
      "lint",
      "testDebugUnitTest",
      ":app:bundleRelease",
      "--console=plain",
    ],
    { cwd: ANDROID }
  );
  if (!/^> Task :app:uploadPostHogProguardMappingsRelease$/m.test(log)) {
    return yield* new ScriptFailure({
      message: "The R8 mapping upload to PostHog didn't run.",
    });
  }
});

/** The SHA-256 fingerprint of the certificate that signed `bundle`. */
export const signingFingerprint = Effect.fn("signingFingerprint")(function* (
  bundle: string
) {
  yield* exec(["jarsigner", "-verify", bundle], {
    failure: `${bundle} isn't validly signed.`,
  });
  const printed = yield* exec(["keytool", "-printcert", "-jarfile", bundle]);
  return /SHA256:\s*(\S+)/.exec(printed)?.[1] ?? "";
});

const requireUploadKey = Effect.fn("requireUploadKey")(function* (
  bundle: string,
  label: string,
  errorFile?: string
) {
  const fingerprint = yield* signingFingerprint(bundle);
  if (fingerprint !== UPLOAD_CERT_SHA256) {
    const message = `${label} is signed with ${fingerprint}, not the upload key.`;
    if (errorFile) {
      yield* (yield* FileSystem.FileSystem).writeFileString(
        errorFile,
        `${message}\n`
      );
    }
    return yield* new ScriptFailure({ message });
  }
});

/** The PostHog map ID in a bundle's posthog-meta.properties. */
export const mapIdOf = (properties: string) =>
  /^io\.posthog\.proguard\.mapid=(.*)$/m.exec(properties)?.[1]?.trim() ?? "";

const SymbolSets = Schema.Struct({
  results: Schema.Array(Schema.Struct({ has_uploaded_file: Schema.Boolean })),
});

const verify = Effect.fn("androidRelease.verify")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const version = yield* env("VERSION");
  const code = yield* env("VERSION_CODE");
  yield* requireUploadKey(BUNDLE, "The bundle");
  const manifest = yield* exec([
    "unzip",
    "-p",
    BUNDLE,
    "base/manifest/AndroidManifest.xml",
  ]);
  // The proto manifest keeps the version code as text, which is all this reads.
  if (!manifest.includes(code)) {
    return yield* new ScriptFailure({
      message: `The bundle's manifest doesn't carry version code ${code}.`,
    });
  }
  // PostHog matches a crash to its mapping by the map ID inside the bundle,
  // so check that this exact ID has an uploaded symbol set.
  const mapId = mapIdOf(
    yield* exec(["unzip", "-p", BUNDLE, "base/assets/posthog-meta.properties"])
  );
  if (!mapId) {
    return yield* new ScriptFailure({
      message:
        "The bundle carries no PostHog map ID, so its crashes can't be symbolicated.",
    });
  }
  const host =
    (yield* optionalEnv("POSTHOG_CLI_HOST")) ?? "https://us.posthog.com";
  const sets = yield* HttpClient.execute(
    HttpClientRequest.get(
      `${host}/api/projects/${yield* env("POSTHOG_CLI_PROJECT_ID")}/error_tracking/symbol_sets/`
    ).pipe(
      HttpClientRequest.setUrlParam("ref", mapId),
      HttpClientRequest.bearerToken(yield* env("POSTHOG_CLI_API_KEY"))
    )
  ).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(SymbolSets)),
    Effect.mapError(
      (error) =>
        new ScriptFailure({
          message: `PostHog's symbol sets didn't answer: ${error.message}`,
        })
    )
  );
  if (!sets.results.some((set) => set.has_uploaded_file)) {
    return yield* new ScriptFailure({
      message: `PostHog has no uploaded R8 mapping for the bundle's map ID ${mapId}.`,
    });
  }
  const out = join(yield* env("RUNNER_TEMP"), "release");
  yield* fs.makeDirectory(out, { recursive: true });
  yield* fs.copyFile(BUNDLE, join(out, bundleName(version)));
  yield* fs.copyFile(MAPPING, join(out, mappingName(version)));
  yield* output({ dir: out });
  yield* summary(
    [
      `- Android: ${bundleName(version)}, version code ${code}, signed with the upload key`,
      `- PostHog: R8 mapping uploaded for map ID ${mapId}`,
    ].join("\n")
  );
});

const playErrorFile = Effect.map(env("RUNNER_TEMP"), (temp) =>
  join(temp, "play-error.txt")
);

const playSecret = Effect.fn("androidRelease.playSecret")(function* () {
  if ((yield* optionalEnv("PLAY_SERVICE_ACCOUNT_JSON")) === undefined) {
    const message = `Missing secret PLAY_SERVICE_ACCOUNT_JSON. ${SETUP}`;
    yield* (yield* FileSystem.FileSystem).writeFileString(
      yield* playErrorFile,
      `${message}\n`
    );
    return yield* new ScriptFailure({ message });
  }
});

// Play gets the exact bundle on the GitHub Release, the one whose mapping
// PostHog has.
const download = Effect.fn("androidRelease.download")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const version = yield* env("VERSION");
  const dir = join(yield* env("RUNNER_TEMP"), "play");
  yield* fs.makeDirectory(dir, { recursive: true });
  yield* gh([
    "release",
    "download",
    yield* env("TAG_NAME"),
    "--dir",
    dir,
    "-p",
    bundleName(version),
    "-p",
    mappingName(version),
  ]).pipe(
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
  yield* requireUploadKey(
    join(dir, bundleName(version)),
    "The release bundle",
    yield* playErrorFile
  );
  yield* output({ dir });
});

// No proof means production already served a newer version, or the
// read-back failed after Play accepted the release (a warning).
const attachProof = Effect.fn("androidRelease.attachProof")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const proof = yield* env("PROOF");
  if (yield* fs.exists(proof)) {
    yield* gh([
      "release",
      "upload",
      yield* env("TAG_NAME"),
      proof,
      "--clobber",
    ]).pipe(
      Effect.mapError((error) => new ScriptFailure({ message: error.message }))
    );
  }
  yield* exec(
    [
      "bun",
      "--no-env-file",
      "scripts/release/android-release-issue.ts",
      "resolved",
      "--version",
      yield* env("VERSION"),
      "--workflow-url",
      yield* env("WORKFLOW_URL"),
    ],
    { cwd: ROOT, echo: true }
  );
});

const USAGE =
  "Usage: bun scripts/ci/android-release.ts resolve | check | secrets | restore-key | gradle | verify | upload <dir> | play-secret | download | attach-proof";

export const main = (args: readonly string[]) =>
  Effect.gen(function* () {
    const [command, arg] = args;
    switch (command) {
      case "resolve":
        return yield* resolve();
      case "check":
        return yield* check();
      case "secrets":
        return yield* requireSecrets("Android release", [
          "ANDROID_UPLOAD_KEYSTORE_BASE64",
          "ANDROID_UPLOAD_KEYSTORE_PASSWORD",
          "POSTHOG_PROJECT_TOKEN",
          "POSTHOG_CLI_API_KEY",
          "POSTHOG_CLI_PROJECT_ID",
        ]).pipe(
          Effect.mapError(
            (error) =>
              new ScriptFailure({ message: `${error.message}. ${SETUP}` })
          )
        );
      case "restore-key":
        return yield* restoreKey();
      case "gradle":
        return yield* gradle();
      case "verify":
        return yield* verify();
      case "upload":
        if (arg) {
          const version = yield* env("VERSION");
          return yield* uploadAssets([
            join(arg, bundleName(version)),
            join(arg, mappingName(version)),
          ]);
        }
        break;
      case "play-secret":
        return yield* playSecret();
      case "download":
        return yield* download();
      case "attach-proof":
        return yield* attachProof();
      default:
        break;
    }
    return yield* new ScriptFailure({ message: USAGE });
  }).pipe(Effect.provide(Layer.mergeAll(Actions.layer, Gh.layer)));

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
