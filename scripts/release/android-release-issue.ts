// Opens, updates and closes the "Android release v<version>" issue for
// android-release.yml.
//   bun --no-env-file scripts/release/android-release-issue.ts failure --version <x.y.z> --workflow-url <url> [--error-file <path>]
//   bun --no-env-file scripts/release/android-release-issue.ts resolved --version <x.y.z> --workflow-url <url>
import { Console, Effect, FileSystem } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { sanitizeAscOutput } from "./apple-release-issue.ts";
import { Gh, gh, ghJson, ReleaseIssues } from "./gh.ts";
import {
  attempt,
  githubWorkflowUrl,
  parseArguments,
  required,
} from "./release-cli.ts";
import { parseVersion } from "./release-version.ts";

export function issueTitle(version: string) {
  parseVersion(version);
  return `Android release v${version}`;
}

export function failureBody({
  version,
  url,
  error,
}: {
  error: string;
  url: string | undefined;
  version: string;
}) {
  return `The Google Play release for v${version} failed.

- Workflow: ${githubWorkflowUrl(url)}

What Play or the workflow said (redacted):

\`\`\`text
${sanitizeAscOutput(error || "No error text; see the workflow log.")}
\`\`\`

Rerun once it's fixed:

\`\`\`bash
gh workflow run android-release.yml --ref main -f version=${version} -f dry_run=false
\`\`\``;
}

const findIssue = Effect.fnUntraced(function* (version: string) {
  const title = issueTitle(version);
  const issues = yield* ghJson(
    [
      "issue",
      "list",
      "--state",
      "all",
      "--search",
      `"${title}" in:title`,
      "--json",
      "number,title,state,url",
    ],
    ReleaseIssues,
    "[]"
  );
  return issues.find((issue) => issue.title === title);
});

const report = Effect.fn("androidReleaseIssue")(function* (
  command: string | undefined,
  values: Record<string, string | undefined>
) {
  const fs = yield* FileSystem.FileSystem;
  const version = yield* attempt(() => required(values.version, "version"));
  yield* attempt(() => parseVersion(version));
  const issue = yield* findIssue(version);
  if (command === "failure") {
    const errorFile = values["error-file"];
    const error =
      errorFile && (yield* fs.exists(errorFile))
        ? yield* fs.readFileString(errorFile)
        : "";
    const body = yield* attempt(() =>
      failureBody({ version, url: values["workflow-url"], error })
    );
    if (!issue) {
      yield* Console.log(
        (yield* gh([
          "issue",
          "create",
          "--title",
          issueTitle(version),
          "--body",
          body,
        ])).trimEnd()
      );
      return;
    }
    if (issue.state === "CLOSED") {
      yield* gh(["issue", "reopen", String(issue.number)]);
    }
    yield* gh(["issue", "comment", String(issue.number), "--body", body]);
    yield* Console.log(issue.url);
    return;
  }
  if (command === "resolved") {
    if (issue?.state === "OPEN") {
      const url = yield* attempt(() =>
        githubWorkflowUrl(values["workflow-url"])
      );
      yield* gh([
        "issue",
        "close",
        String(issue.number),
        "--comment",
        `Submitted to Google Play by ${url}.`,
      ]);
    }
    return;
  }
  return yield* new ScriptFailure({
    message: "Expected the failure or resolved command.",
  });
});

const main = Effect.fn("main")(function* (argv: string[]) {
  const [command, ...args] = argv;
  const values = yield* attempt(() => parseArguments(args));
  yield* report(command, values).pipe(
    Effect.provide(Gh.layer),
    Effect.mapError((error) =>
      error instanceof ScriptFailure
        ? error
        : new ScriptFailure({ message: error.message })
    )
  );
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
