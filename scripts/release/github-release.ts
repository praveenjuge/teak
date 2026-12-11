import { Console, Data, type Duration, Effect } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { Gh, type GhAnswer } from "./gh.ts";
import { pollUntil } from "./release-cli.ts";

// Each version has one GitHub Release, named after its tag. Version Tag
// creates it right after the tag (`create`); the release workflows only
// upload assets to it, waiting for it first (`wait`) because a tag push can
// start them a moment before the release exists.

/** `gh` refused, or the release's identity is unsafe to pass to it. */
export class GitHubReleaseFailed extends Data.TaggedError(
  "GitHubReleaseFailed"
)<{ readonly message: string }> {}

class ReleaseMissing extends Data.TaggedError("ReleaseMissing")<{
  readonly tag: string;
}> {}

const failure = (answer: GhAnswer, fallback: string) =>
  new GitHubReleaseFailed({
    message: answer.stderr.trim() || answer.stdout.trim() || fallback,
  });

const validated = (repository: string, tag: string) =>
  /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(repository) &&
  /^v\d+\.\d+\.\d+$/.test(tag)
    ? Effect.void
    : Effect.fail(
        new GitHubReleaseFailed({ message: "Invalid GitHub Release identity." })
      );

/** Succeeds when the release exists; a missing one is a `ReleaseMissing`. */
const viewRelease = Effect.fnUntraced(function* (
  repository: string,
  tag: string
) {
  const gh = yield* Gh;
  const answer = yield* gh.run([
    "release",
    "view",
    tag,
    "--repo",
    repository,
    "--json",
    "tagName",
  ]);
  if (answer.status === 0) {
    return;
  }
  if (answer.status !== 127 && /release not found/i.test(answer.stderr)) {
    return yield* new ReleaseMissing({ tag });
  }
  return yield* failure(answer, `Could not read GitHub Release ${tag}.`);
});

/** The release's title and notes, the same for every version. */
export const releaseCreateArgs = (repository: string, tag: string) => [
  "release",
  "create",
  tag,
  "--repo",
  repository,
  "--verify-tag",
  "--title",
  tag,
  "--generate-notes",
];

/** Creates the tag's release unless it exists. */
export const createRelease = Effect.fn("createRelease")(function* (
  repository: string,
  tag: string
) {
  yield* validated(repository, tag);
  const missing = yield* viewRelease(repository, tag).pipe(
    Effect.as(false),
    Effect.catchTag("ReleaseMissing", () => Effect.succeed(true))
  );
  if (!missing) {
    return "exists" as const;
  }
  const answer = yield* (yield* Gh).run(releaseCreateArgs(repository, tag));
  if (answer.status !== 0) {
    return yield* failure(answer, `Could not create GitHub Release ${tag}.`);
  }
  return "created" as const;
});

/** Waits for Version Tag to create the tag's release. */
export const waitForRelease = Effect.fn("waitForRelease")(function* (
  repository: string,
  tag: string,
  { timeout = "10 minutes" }: { timeout?: Duration.Input } = {}
) {
  yield* validated(repository, tag);
  yield* pollUntil(() => viewRelease(repository, tag), {
    interval: "15 seconds",
    timeout,
    retryOn: (error) => error._tag === "ReleaseMissing",
    onRetry: () => Console.log(`Waiting for GitHub Release ${tag}…`),
  }).pipe(
    Effect.catchTag(
      "ReleaseMissing",
      () =>
        new GitHubReleaseFailed({
          message: `GitHub Release ${tag} doesn't exist. The Version Tag workflow creates it with the tag; for an older tag, run \`bun --no-env-file scripts/release/github-release.ts create ${repository} ${tag}\` and rerun this workflow.`,
        })
    )
  );
});

const main = Effect.fn("githubRelease")(function* (argv: string[]) {
  const [command, repository = "", tag = ""] = argv;
  const program = Effect.gen(function* () {
    if (command === "create") {
      const outcome = yield* createRelease(repository, tag);
      yield* Console.log(
        outcome === "created"
          ? `Created GitHub Release ${tag}.`
          : `GitHub Release ${tag} already exists.`
      );
      return;
    }
    if (command === "wait") {
      yield* waitForRelease(repository, tag);
      return;
    }
    return yield* new GitHubReleaseFailed({
      message: "Usage: github-release.ts create|wait <owner/repo> <tag>",
    });
  });
  yield* program.pipe(
    Effect.provide(Gh.layer),
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
