import { Console, Effect, FileSystem } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { attempt, parseArguments, readJson, required } from "./release-cli.ts";
import { parseVersion } from "./release-version.ts";

const reviewStates = new Set([
  "WAITING_FOR_REVIEW",
  "IN_REVIEW",
  "PENDING_APPLE_RELEASE",
  "PROCESSING_FOR_DISTRIBUTION",
  "READY_FOR_DISTRIBUTION",
  "READY_FOR_SALE",
]);

export const rejectedStates = new Set([
  "DEVELOPER_REJECTED",
  "INVALID_BINARY",
  "METADATA_REJECTED",
  "REJECTED",
]);

/**
 * Where an App Store version stands while apple-release.yml waits for it:
 * submitted (waiting for review or later), rejected, or still on its way.
 */
export function releasePhase(state: string): "pending" | "rejected" | "review" {
  const normalized = state.trim().toUpperCase();
  if (reviewStates.has(normalized)) {
    return "review";
  }
  return rejectedStates.has(normalized) ? "rejected" : "pending";
}

/** An App Store Connect API resource as `asc --output json` prints it. */
export interface AscResource {
  attributes?: Record<string, string | undefined>;
  id?: string;
  relationships?: Record<string, { data?: { id?: string } } | undefined>;
  type?: string;
}

export interface AscDocument extends AscResource {
  data?: AscResource | AscResource[];
  included?: AscResource[];
}

interface ExpectedRelease {
  buildId?: string;
  buildNumber?: string;
  platform?: string;
  submissionId?: string;
  version?: string;
  versionId?: string;
}

const firstRow = (payload: AscDocument | undefined): AscResource | undefined =>
  (Array.isArray(payload?.data) ? payload.data[0] : payload?.data) ?? payload;

function versionRecord(payload: AscDocument | undefined) {
  const row = firstRow(payload);
  const attributes: Record<string, string | undefined> =
    row?.attributes ??
    (row as Record<string, string | undefined> | undefined) ??
    {};
  return {
    id: row?.id ?? attributes.id,
    version: attributes.versionString ?? attributes.version,
    platform: attributes.platform,
    state:
      attributes.appVersionState ??
      attributes.appStoreState ??
      attributes.state,
    releaseType: attributes.releaseType,
    buildId:
      attributes.buildId ??
      row?.relationships?.build?.data?.id ??
      payload?.included?.find((item) => item.type === "builds")?.id,
    buildNumber: attributes.buildNumber ?? attributes.buildVersion,
    submissionId:
      attributes.submissionId ??
      row?.relationships?.appStoreVersionSubmission?.data?.id,
  };
}

function buildRecord(payload: AscDocument | undefined) {
  const row = firstRow(payload);
  const preReleaseVersion = payload?.included?.find(
    (item) => item.type === "preReleaseVersions"
  );
  return {
    id: row?.id,
    buildNumber: row?.attributes?.version,
    processingState: row?.attributes?.processingState,
    version: preReleaseVersion?.attributes?.version,
    platform: preReleaseVersion?.attributes?.platform,
  };
}

function submissionRecord(payload: AscDocument | undefined) {
  const row = firstRow(payload);
  return {
    id: row?.id,
    state: row?.attributes?.state,
    platform: row?.attributes?.platform,
    versionId: row?.relationships?.appStoreVersionForReview?.data?.id,
  };
}

function same(actual: unknown, expected: unknown, label: string) {
  if (required(actual, label) !== required(expected, `expected ${label}`)) {
    throw new Error(
      `${label} mismatch: received ${actual}, expected ${expected}.`
    );
  }
}

export function verifyReleaseProof({
  versionList,
  versionView,
  build,
  submission,
  expected,
}: {
  build: AscDocument;
  expected: ExpectedRelease;
  submission: AscDocument;
  versionList: AscDocument;
  versionView: AscDocument;
}) {
  const version = required(expected.version, "expected version");
  parseVersion(version);
  const platform = required(
    expected.platform,
    "expected platform"
  ).toUpperCase();
  if (!new Set(["IOS", "MAC_OS"]).has(platform)) {
    throw new Error(`Unsupported platform: ${platform}.`);
  }

  const listed = versionRecord(versionList);
  const viewed = versionRecord(versionView);
  const exactBuild = buildRecord(build);
  const exactSubmission = submissionRecord(submission);
  const versionId = required(
    expected.versionId ?? listed.id ?? viewed.id,
    "version ID"
  );
  const buildId = required(expected.buildId, "expected build ID");
  const buildNumber = required(expected.buildNumber, "expected build number");

  same(listed.id, versionId, "listed version ID");
  same(viewed.id, versionId, "viewed version ID");
  same(listed.version, version, "listed version");
  if (viewed.version) {
    same(viewed.version, version, "viewed version");
  }
  same(String(listed.platform).toUpperCase(), platform, "listed platform");
  if (viewed.platform) {
    same(String(viewed.platform).toUpperCase(), platform, "viewed platform");
  }

  const state = required(
    listed.state ?? viewed.state,
    "release state"
  ).toUpperCase();
  if (!reviewStates.has(state)) {
    throw new Error(
      `Release state ${state} is not waiting for review or later.`
    );
  }
  for (const candidate of [listed.state, viewed.state].filter(Boolean)) {
    same(String(candidate).toUpperCase(), state, "release state");
  }

  same(listed.releaseType, "AFTER_APPROVAL", "release type");
  if (viewed.releaseType) {
    same(viewed.releaseType, "AFTER_APPROVAL", "viewed release type");
  }
  same(viewed.buildId, buildId, "attached build ID");
  if (viewed.buildNumber) {
    same(viewed.buildNumber, buildNumber, "attached build number");
  }
  same(exactBuild.id, buildId, "exact build ID");
  same(exactBuild.buildNumber, buildNumber, "exact build number");
  same(exactBuild.version, version, "exact build marketing version");
  same(
    String(exactBuild.platform).toUpperCase(),
    platform,
    "exact build platform"
  );
  same(exactBuild.processingState, "VALID", "build processing state");

  const submissionId = required(expected.submissionId, "submission ID");
  same(exactSubmission.id, submissionId, "exact submission ID");
  same(exactSubmission.versionId, versionId, "submission version ID");
  same(
    String(exactSubmission.platform).toUpperCase(),
    platform,
    "submission platform"
  );
  const submissionState = required(
    exactSubmission.state,
    "submission state"
  ).toUpperCase();
  if (["WAITING_FOR_REVIEW", "IN_REVIEW"].includes(state)) {
    same(submissionState, state, "in-flight submission state");
  }

  return {
    version,
    platform,
    versionId,
    state,
    releaseType: "AFTER_APPROVAL",
    buildId,
    buildNumber,
    processingState: "VALID",
    submissionId,
    submissionState,
  };
}

export type ReleaseProof = ReturnType<typeof verifyReleaseProof>;

const main = Effect.fn("appleReleaseProof")(function* (argv: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const [command, ...args] = argv;
  if (command === "phase") {
    yield* Console.log(releasePhase(args[0] ?? ""));
    return;
  }
  if (command !== "verify") {
    return yield* new ScriptFailure({
      message: "Expected the verify or phase command.",
    });
  }
  const values = yield* attempt(() => parseArguments(args));
  const inputs = yield* Effect.all({
    versionList: readJson<AscDocument>(values["version-list"], "version list"),
    versionView: readJson<AscDocument>(values["version-view"], "version view"),
    build: readJson<AscDocument>(values.build, "exact build"),
    submission: readJson<AscDocument>(values.submission, "exact submission"),
    expected: readJson<ExpectedRelease>(values.expected, "expected release"),
  });
  const proof = yield* attempt(() => verifyReleaseProof(inputs));
  const output = `${JSON.stringify(proof, null, 2)}\n`;
  if (values.output) {
    yield* fs.writeFileString(values.output, output, { mode: 0o600 });
  } else {
    yield* Console.log(output.trimEnd());
  }
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
