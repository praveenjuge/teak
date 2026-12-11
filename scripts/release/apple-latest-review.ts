import {
  Console,
  Context,
  Data,
  Effect,
  FileSystem,
  Layer,
  Schema,
} from "effect";
import { ChildProcessSpawner } from "effect/process";
import { runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { type AscResource, rejectedStates } from "./apple-release-proof.ts";
import { attempt, pollUntil } from "./release-cli.ts";
import { parseVersion } from "./release-version.ts";

/** What `asc ... --output json` prints for the commands this script runs. */
export interface AscReply {
  data?: AscResource | AscResource[];
  state?: string;
}

/** An `asc` run that failed, or a wait on App Store Connect that ran out. */
export class AscFailed extends Data.TaggedError("AscFailed")<{
  readonly message: string;
}> {}

/**
 * asc prints JSON:API documents; this script reads only the fields
 * `AscReply` names, so any JSON object is accepted and read through it.
 */
const AscJson = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Unknown)
);

/** The App Store Connect CLI. */
export class Asc extends Context.Service<
  Asc,
  { readonly run: (args: string[]) => Effect.Effect<AscReply, AscFailed> }
>()("@teak/scripts/release/Asc") {
  /** `asc` on PATH, asked for JSON. */
  static readonly layer = Layer.effect(
    Asc,
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const run = Effect.fnUntraced(function* (args: string[]) {
        const result = yield* runCommand(["asc", ...args, "--output", "json"], {
          timeoutMs: 5 * 60_000,
        }).pipe(
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            spawner
          ),
          Effect.mapError(
            (error) =>
              new AscFailed({
                message: `asc ${args.join(" ")} failed: ${error.message}`,
              })
          )
        );
        if (result.exitCode !== 0) {
          return yield* new AscFailed({
            message: `asc ${args.join(" ")} failed: ${(result.stderr || result.stdout).trim()}`,
          });
        }
        if (!result.stdout.trim()) {
          return {};
        }
        const reply = yield* Schema.decodeUnknownEffect(AscJson)(
          result.stdout
        ).pipe(
          Effect.mapError(
            (error) =>
              new AscFailed({
                message: `asc ${args.join(" ")} printed unexpected JSON: ${error.message}`,
              })
          )
        );
        return reply as AscReply;
      });
      return { run };
    })
  );
}

const asc = Effect.fnUntraced(function* (args: string[]) {
  return yield* (yield* Asc).run(args);
});

interface ReviewVersion {
  id: string;
  state: string;
  version: string;
}

const rows = (reply: AscReply): AscResource[] | undefined =>
  Array.isArray(reply.data) ? reply.data : undefined;

const row = (reply: AscReply): AscResource | undefined =>
  Array.isArray(reply.data) ? undefined : reply.data;

const cancellableStates = new Set([
  "IN_REVIEW",
  "PENDING_APPLE_RELEASE",
  "PENDING_DEVELOPER_RELEASE",
  "WAITING_FOR_EXPORT_COMPLIANCE",
  "WAITING_FOR_REVIEW",
]);
const cancellationReadyStates = new Set([
  "DEVELOPER_REJECTED",
  "PREPARE_FOR_SUBMISSION",
  "READY_FOR_REVIEW",
]);
const reusableStates = new Set(["PREPARE_FOR_SUBMISSION", "READY_FOR_REVIEW"]);
const releasedStates = new Set([
  "PROCESSING_FOR_DISTRIBUTION",
  "READY_FOR_DISTRIBUTION",
  "READY_FOR_SALE",
]);
const completedStates = new Set([
  "IN_REVIEW",
  "PENDING_APPLE_RELEASE",
  "PENDING_DEVELOPER_RELEASE",
  "PROCESSING_FOR_DISTRIBUTION",
  "READY_FOR_DISTRIBUTION",
  "READY_FOR_SALE",
  "WAITING_FOR_EXPORT_COMPLIANCE",
  "WAITING_FOR_REVIEW",
]);
const mutableStates = new Set([
  "",
  "PREPARE_FOR_SUBMISSION",
  "READY_FOR_REVIEW",
]);

function compareVersions(left: string, right: string) {
  const a = parseVersion(left);
  const b = parseVersion(right);
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) {
      return a[index] - b[index];
    }
  }
  return 0;
}

function normalizeVersion(resource: AscResource | undefined): ReviewVersion {
  const attributes = resource?.attributes ?? {};
  const version = attributes.versionString;
  if (typeof resource?.id !== "string" || typeof version !== "string") {
    throw new Error(
      "Every App Store version must have an id and versionString."
    );
  }
  parseVersion(version);
  return {
    id: resource.id,
    state: attributes.appVersionState ?? attributes.appStoreState ?? "",
    version,
  };
}

function newest(versions: ReviewVersion[]): ReviewVersion | undefined {
  return versions.toSorted((left, right) =>
    compareVersions(right.version, left.version)
  )[0];
}

export function planLatestReviewVersion(
  response: AscReply | undefined,
  targetVersion: string
) {
  parseVersion(targetVersion);
  const listed = response && rows(response);
  if (!listed) {
    throw new Error(
      "Expected an App Store versions response with a data array."
    );
  }
  const versions = listed.map(normalizeVersion);
  const newer = versions.find(
    (candidate) => compareVersions(candidate.version, targetVersion) > 0
  );
  if (newer) {
    throw new Error(
      `App Store version ${newer.version} is newer than requested ${targetVersion}.`
    );
  }

  const targets = versions.filter(
    (candidate) => candidate.version === targetVersion
  );
  if (targets.length > 1) {
    throw new Error(`Multiple App Store versions match ${targetVersion}.`);
  }
  const target = targets[0];
  const activeOlder = versions.filter(
    (candidate) =>
      candidate.version !== targetVersion &&
      cancellableStates.has(candidate.state)
  );
  if (activeOlder.length > 1) {
    throw new Error(
      `Multiple older App Store versions have active reviews: ${activeOlder
        .map((candidate) => `${candidate.version}/${candidate.state}`)
        .join(", ")}.`
    );
  }

  const reusableOlder = versions.filter(
    (candidate) =>
      candidate.version !== targetVersion && reusableStates.has(candidate.state)
  );
  const rejectedOlder = versions.filter(
    (candidate) =>
      candidate.version !== targetVersion && rejectedStates.has(candidate.state)
  );
  const rejectedTarget =
    target && rejectedStates.has(target.state) ? target : undefined;
  const superseded =
    rejectedTarget ??
    (target && !mutableStates.has(target.state)
      ? undefined
      : (activeOlder[0] ??
        (target
          ? undefined
          : (newest(reusableOlder) ?? newest(rejectedOlder)))));
  const source = newest(
    versions.filter(
      (candidate) =>
        candidate.version !== targetVersion &&
        releasedStates.has(candidate.state)
    )
  );

  return {
    cancelSuperseded: Boolean(
      superseded && cancellableStates.has(superseded.state)
    ),
    removeSuperseded: Boolean(
      superseded && rejectedStates.has(superseded.state)
    ),
    promoteSuperseded: Boolean(superseded && !target),
    sourceVersion: source?.version ?? "",
    supersededId: superseded?.id ?? "",
    supersededState: superseded?.state ?? "",
    supersededVersion: superseded?.version ?? "",
    targetId: target?.id ?? "",
    targetState: target?.state ?? "",
  };
}

/** Not there yet; asked again in 15 seconds, for up to 10 minutes. */
class NotYet extends Data.TaggedError("NotYet") {}

const waitUntil = <A>(
  check: Effect.Effect<A | undefined, AscFailed, Asc>,
  timedOut: string
) =>
  pollUntil(
    () =>
      Effect.flatMap(check, (value) =>
        value === undefined ? Effect.fail(new NotYet()) : Effect.succeed(value)
      ),
    {
      interval: "15 seconds",
      timeout: "10 minutes",
      retryOn: (error) => error._tag === "NotYet",
    }
  ).pipe(
    Effect.catchTag("NotYet", () =>
      Effect.fail(new AscFailed({ message: timedOut }))
    )
  );

const waitForCancellation = (versionId: string) =>
  waitUntil(
    asc(["versions", "view", "--version-id", versionId]).pipe(
      Effect.map((version) =>
        cancellationReadyStates.has(version.state ?? "") ? version : undefined
      )
    ),
    `Timed out waiting for App Store version ${versionId} cancellation.`
  );

function reviewSubmissionState(response: AscReply) {
  return row(response)?.attributes?.state ?? response.state ?? "";
}

const waitForReviewSubmissionCompletion = (submissionId: string) =>
  waitUntil(
    asc(["review", "submissions-get", "--id", submissionId]).pipe(
      Effect.map((submission) =>
        reviewSubmissionState(submission) === "COMPLETE" ? true : undefined
      )
    ),
    `Timed out waiting for App Review submission ${submissionId} to complete.`
  );

const refuse = (message: string) => Effect.fail(new AscFailed({ message }));

const removeRejectedVersionFromReview = Effect.fnUntraced(function* ({
  appId,
  platform,
  versionId,
}: {
  appId: string;
  platform: string;
  versionId: string;
}) {
  const submissions = rows(
    yield* asc([
      "review",
      "submissions-list",
      "--app",
      appId,
      "--platform",
      platform,
      "--state",
      "UNRESOLVED_ISSUES",
      "--include",
      "appStoreVersionForReview",
      "--paginate",
    ])
  );
  if (!submissions) {
    return yield* refuse("Expected unresolved App Review submissions data.");
  }
  if (submissions.length === 0) {
    return;
  }

  const matches: { itemId: string; submissionId: string }[] = [];
  const matchingSubmissions: string[] = [];
  for (const submission of submissions) {
    if (typeof submission.id !== "string") {
      return yield* refuse(
        "Every unresolved App Review submission must have an id."
      );
    }
    if (
      submission.relationships?.appStoreVersionForReview?.data?.id === versionId
    ) {
      matchingSubmissions.push(submission.id);
    }
    const items = rows(
      yield* asc([
        "review",
        "items",
        "list",
        "--submission",
        submission.id,
        "--fields",
        "state,appStoreVersion",
        "--include",
        "appStoreVersion",
        "--paginate",
      ])
    );
    if (!items) {
      return yield* refuse("Expected App Review submission items data.");
    }
    for (const item of items) {
      if (item.relationships?.appStoreVersion?.data?.id === versionId) {
        matches.push({ itemId: item.id ?? "", submissionId: submission.id });
      }
    }
  }
  if (
    matches.length === 0 &&
    (matchingSubmissions.length === 1 || submissions.length === 1)
  ) {
    yield* waitForReviewSubmissionCompletion(
      matchingSubmissions[0] ?? submissions[0].id ?? ""
    );
    return;
  }
  if (
    matches.length !== 1 ||
    typeof matches[0].itemId !== "string" ||
    matches[0].itemId === ""
  ) {
    return yield* refuse(
      `Expected exactly one rejected App Review item for version ${versionId}.`
    );
  }

  const match = matches[0];
  yield* asc([
    "review",
    "items",
    "update",
    "--id",
    match.itemId,
    "--removed",
    "true",
    "--confirm",
  ]);
  yield* waitForReviewSubmissionCompletion(match.submissionId);
});

function mutationForState(
  state: string,
  allowCancelledDeveloperRejection: boolean
) {
  if (mutableStates.has(state)) {
    return true;
  }
  if (rejectedStates.has(state) && allowCancelledDeveloperRejection) {
    return true;
  }
  if (completedStates.has(state)) {
    return false;
  }
  throw new Error(`Refusing to mutate App Store version in state: ${state}`);
}

const mutation = (state: string, allowCancelledDeveloperRejection: boolean) =>
  Effect.try({
    try: () => mutationForState(state, allowCancelledDeveloperRejection),
    catch: (error) => new AscFailed({ message: (error as Error).message }),
  });

const plan = (response: AscReply, targetVersion: string) =>
  Effect.try({
    try: () => planLatestReviewVersion(response, targetVersion),
    catch: (error) => new AscFailed({ message: (error as Error).message }),
  });

/**
 * Makes `targetVersion` the one App Store version in review: cancels or
 * removes a superseded one, or promotes it to the target. A dry run only plans.
 */
export const applyLatestReviewVersion = Effect.fn("applyLatestReviewVersion")(
  function* ({
    appId,
    dryRun,
    platform,
    response,
    targetVersion,
  }: {
    appId: string;
    dryRun: boolean;
    platform: string;
    response: AscReply;
    targetVersion: string;
  }) {
    const planned = yield* plan(response, targetVersion);
    if (planned.targetId) {
      yield* mutation(planned.targetState, planned.removeSuperseded);
    }
    if (dryRun) {
      return { ...planned, mutate: false };
    }

    if (planned.cancelSuperseded) {
      yield* asc([
        "submit",
        "cancel",
        "--version-id",
        planned.supersededId,
        "--app",
        appId,
        "--confirm",
      ]);
      yield* waitForCancellation(planned.supersededId);
    }
    if (planned.removeSuperseded) {
      yield* removeRejectedVersionFromReview({
        appId,
        platform,
        versionId: planned.supersededId,
      });
    }

    let targetId = planned.targetId;
    let targetState = planned.targetState;
    if (targetId && planned.removeSuperseded) {
      const target = yield* asc(["versions", "view", "--version-id", targetId]);
      targetState =
        target.state ?? row(target)?.attributes?.appVersionState ?? targetState;
    }
    if (planned.promoteSuperseded) {
      yield* asc([
        "versions",
        "update",
        "--version-id",
        planned.supersededId,
        "--version",
        targetVersion,
        "--release-type",
        "AFTER_APPROVAL",
      ]);
      const exact = rows(
        yield* asc([
          "versions",
          "list",
          "--app",
          appId,
          "--platform",
          platform,
          "--version",
          targetVersion,
          "--limit",
          "2",
        ])
      );
      if (exact?.length !== 1 || exact[0].id !== planned.supersededId) {
        return yield* refuse(
          `App Store did not promote exactly one version to ${targetVersion}.`
        );
      }
      targetId = exact[0].id;
      targetState =
        exact[0].attributes?.appVersionState ??
        exact[0].attributes?.appStoreState ??
        "";
    }

    return {
      ...planned,
      mutate: yield* mutation(
        targetState,
        planned.removeSuperseded ||
          (planned.cancelSuperseded && planned.promoteSuperseded)
      ),
      targetId,
      targetState,
    };
  }
);

const USAGE =
  "Usage: bun scripts/release/apple-latest-review.ts plan <versions-json> <target-version> | apply <versions-json> <target-version> <app-id> <platform> <dry-run>";

const main = Effect.fn("appleLatestReview")(function* (argv: string[]) {
  const fs = yield* FileSystem.FileSystem;
  const [command, inputPath, targetVersion, appId, platform, dryRun] = argv;
  if (!(inputPath && targetVersion)) {
    return yield* new ScriptFailure({ message: USAGE });
  }
  const response = (yield* fs.readFileString(inputPath).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(AscJson)),
    Effect.mapError(
      (error) =>
        new ScriptFailure({
          message: `Could not read ${inputPath}: ${error.message}`,
        })
    )
  )) as AscReply;
  if (command === "plan" && !appId) {
    const planned = yield* attempt(() =>
      planLatestReviewVersion(response, targetVersion)
    );
    yield* Console.log(JSON.stringify(planned));
    return;
  }
  if (
    command !== "apply" ||
    !appId ||
    !platform ||
    !["true", "false"].includes(dryRun ?? "")
  ) {
    return yield* new ScriptFailure({ message: USAGE });
  }
  const result = yield* applyLatestReviewVersion({
    appId,
    dryRun: dryRun === "true",
    platform,
    response,
    targetVersion,
  }).pipe(
    Effect.provide(Asc.layer),
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
  yield* Console.log(JSON.stringify(result));
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
