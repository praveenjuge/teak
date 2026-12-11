/**
 * What the Apple release steps share: the app's identity, each platform's
 * build settings, and asc and file helpers.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { Effect, FileSystem, Schema } from "effect";
import { ScriptFailure } from "../../lib/runtime.ts";
import { Asc } from "../../release/apple-latest-review.ts";
import { Gh } from "../../release/gh.ts";
import { env, exec } from "../actions.ts";

export const ROOT = join(import.meta.dir, "../../..");

export const TEAM_ID = "LW385M78LW";
export const APP_GROUP = "group.com.praveenjuge.teak";
export const APP_BUNDLE_ID = "com.praveenjuge.teak";
export const SHARE_EXTENSION_BUNDLE_ID = "com.praveenjuge.teak.share-extension";
export const SAFARI_EXTENSION_BUNDLE_ID =
  "com.praveenjuge.teak.safari-extension";
export const WIDGETS_EXTENSION_BUNDLE_ID = "com.praveenjuge.teak.widgets";
export const EXTENSION_BUNDLE_IDS = [
  SHARE_EXTENSION_BUNDLE_ID,
  SAFARI_EXTENSION_BUNDLE_ID,
  WIDGETS_EXTENSION_BUNDLE_ID,
] as const;
/** The Expo iPhone app used builds 1-89; the native app continues above them. */
export const MINIMUM_BUILD_NUMBER = 90;
export const PROJECT_PATH = "apps/apple/Teak.xcodeproj";
export const SCHEME_NAME = "Teak";
export const EXPECTED_APP_API_URL = "https://teakvault.com/api";
export const POSTHOG_CLI_VERSION = "0.18.10";
export const POSTHOG_CLI_HOST = "https://us.posthog.com";
export const SETUP =
  'See "Apple one-time setup" in .agents/runbooks/releases.md.';

/** One App Store platform and how it builds. */
export interface Platform {
  readonly artifact: "ipa" | "pkg";
  readonly destination: string;
  readonly label: string;
  readonly platform: "IOS" | "MAC_OS";
  readonly profile_type: string;
  readonly slug: "ios" | "macos";
}

export const PLATFORMS: Record<Platform["slug"], Platform> = {
  ios: {
    platform: "IOS",
    slug: "ios",
    label: "iOS",
    destination: "generic/platform=iOS",
    profile_type: "IOS_APP_STORE",
    artifact: "ipa",
  },
  macos: {
    platform: "MAC_OS",
    slug: "macos",
    label: "macOS",
    destination: "generic/platform=macOS",
    profile_type: "MAC_APP_STORE",
    artifact: "pkg",
  },
};

/** The workflow's platforms input as its job matrix. */
const MATRIX: Record<string, readonly Platform[]> = {
  ios: [PLATFORMS.ios],
  macos: [PLATFORMS.macos],
  both: [PLATFORMS.ios, PLATFORMS.macos],
};

export const matrixFor = (platforms: string) => {
  const include = Object.hasOwn(MATRIX, platforms)
    ? MATRIX[platforms]
    : undefined;
  return include && { include };
};

/** The job's platform, from its PLATFORM variable. */
export const currentPlatform = env("PLATFORM").pipe(
  Effect.flatMap((name) => {
    const found = Object.values(PLATFORMS).find(
      (candidate) => candidate.platform === name
    );
    return found
      ? Effect.succeed(found)
      : Effect.fail(
          new ScriptFailure({ message: `Unknown platform ${name}.` })
        );
  })
);

/** A file in the job's temporary folder. */
export const temp = (name: string) =>
  env("RUNNER_TEMP").pipe(Effect.map((dir) => join(dir, name)));

/**
 * The first of `paths` in `value` that holds a string or number, as a
 * string, like jq's `.a.b // .c // empty`.
 */
export const pick = (
  value: unknown,
  ...paths: readonly (readonly (string | number)[])[]
): string | undefined => {
  for (const path of paths) {
    let current: unknown = value;
    for (const key of path) {
      current =
        current !== null && typeof current === "object"
          ? (current as Record<string | number, unknown>)[key]
          : undefined;
    }
    if (typeof current === "number" || typeof current === "boolean") {
      return String(current);
    }
    if (typeof current === "string" && current !== "") {
      return current;
    }
  }
};

/** A JSON:API reply's `data` rows. */
export const rowsOf = (value: unknown): readonly Record<string, unknown>[] => {
  const data =
    value !== null && typeof value === "object"
      ? (value as { data?: unknown }).data
      : undefined;
  return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
};

/** An App Store version row's state. */
export const versionState = (row: unknown) =>
  pick(row, ["attributes", "appVersionState"], ["attributes", "appStoreState"]);

/** Runs `asc ... --output json` and answers what it printed. */
export const asc = (args: readonly string[]) =>
  Asc.use((service) => service.run([...args])).pipe(
    Effect.map((reply) => reply as Record<string, unknown>),
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );

/** Like `asc`, but answers undefined instead of failing. */
export const ascMaybe = (args: readonly string[]) =>
  asc(args).pipe(Effect.orElseSucceed(() => undefined));

const Json = Schema.fromJsonString(Schema.Unknown);

/** Parses JSON a command printed, failing with `label` in the message. */
export const parseJson = (text: string, label: string) =>
  Schema.decodeUnknownEffect(Json)(text).pipe(
    Effect.mapError(
      () => new ScriptFailure({ message: `${label} printed unexpected JSON.` })
    )
  );

/** Reads a JSON file the workflow or an earlier step wrote. */
export const readJsonFile = Effect.fn("apple.readJsonFile")(function* (
  path: string
) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs
    .readFileString(path)
    .pipe(
      Effect.mapError(
        () => new ScriptFailure({ message: `Could not read ${path}.` })
      )
    );
  return yield* parseJson(text, path);
});

/** A file's SHA-256, in hex. */
export const sha256File = Effect.fn("apple.sha256File")(function* (
  path: string
) {
  const fs = yield* FileSystem.FileSystem;
  const bytes = yield* fs
    .readFile(path)
    .pipe(
      Effect.mapError(
        () => new ScriptFailure({ message: `Could not read ${path}.` })
      )
    );
  return createHash("sha256").update(bytes).digest("hex");
});

/** The release manifest a run attached for `platform`, named for the version. */
export const manifestName = (slug: string, version: string) =>
  `teak-apple-${slug}-${version}-app-store.json`;

/**
 * Downloads the release's manifest for this platform into the job's temp
 * folder and parses it; undefined when the release doesn't have one.
 */
export const priorManifest = Effect.fn("apple.priorManifest")(function* (
  slug: string,
  version: string
) {
  const fs = yield* FileSystem.FileSystem;
  const name = manifestName(slug, version);
  const path = yield* temp(`prior-apple-${slug}-${name}`);
  yield* fs.remove(path, { force: true }).pipe(Effect.ignore);
  const answer = yield* (yield* Gh).run([
    "release",
    "download",
    `v${version}`,
    "--pattern",
    name,
    "--output",
    path,
  ]);
  if (answer.status !== 0) {
    return;
  }
  return yield* readJsonFile(path);
});

/** `asc auth status --validate`, printed as a table for the job log. */
export const validateAsc = (keyPath?: string) =>
  exec(["asc", "auth", "status", "--validate", "--output", "table"], {
    echo: true,
    env: keyPath === undefined ? undefined : { ASC_PRIVATE_KEY_PATH: keyPath },
  });
