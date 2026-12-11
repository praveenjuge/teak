import { Console, Effect, FileSystem } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { Gh, gh, ghJson, type ReleaseIssue, ReleaseIssues } from "./gh.ts";
import {
  attempt,
  githubWorkflowUrl,
  parseArguments,
  required,
} from "./release-cli.ts";
import { parseVersion } from "./release-version.ts";

export type { ReleaseIssue } from "./gh.ts";

type Flags = Record<string, string | undefined>;

const liveStates = new Set(["READY_FOR_DISTRIBUTION", "READY_FOR_SALE"]);

const dashboardStart = "<!-- apple-release-dashboard:start -->";
const dashboardEnd = "<!-- apple-release-dashboard:end -->";

export function issueTitle(version: string) {
  parseVersion(version);
  return `Apple release v${version}`;
}

export function exactIssue(issues: readonly ReleaseIssue[], version: string) {
  const title = issueTitle(version);
  return issues.find((issue) => issue.title === title);
}

export function isLiveState(state: unknown) {
  return liveStates.has(String(state).trim().toUpperCase());
}

export function isStorefrontLive(
  state: unknown,
  storefrontVersion: unknown,
  targetVersion: unknown
) {
  return (
    isLiveState(state) &&
    String(storefrontVersion).trim() === String(targetVersion).trim()
  );
}

/**
 * The Mac ships once iOS is live: the platforms share one app info (age
 * rating, review details). A Mac version that already exists was started by a
 * run, which reports its own failures.
 */
export function isMacReleaseDue(iosState: unknown, macState: unknown) {
  return (
    isLiveState(iosState) &&
    String(macState).trim().toUpperCase() === "NOT_CREATED"
  );
}

export function openReleaseVersions(issues: readonly ReleaseIssue[]): string[] {
  return issues
    .filter((issue) => issue.state === "OPEN")
    .map((issue) => /^Apple release v(\d+\.\d+\.\d+)$/.exec(issue.title)?.[1])
    .filter((version): version is string => Boolean(version))
    .sort((left, right) =>
      left.localeCompare(right, undefined, { numeric: true })
    );
}

export function releaseDashboard(body: string | undefined, values: Flags) {
  const stateKey = [
    values["ios-state"],
    values["ios-store-version"],
    values["safari-state"],
    values["safari-store-version"],
  ]
    .map((value) =>
      String(value || "UNKNOWN")
        .trim()
        .toUpperCase()
    )
    .join("|");
  const block = `${dashboardStart}
<!-- apple-release-state:${stateKey} -->
## Current release status

| Platform | App Store Connect | Public storefront |
| --- | --- | --- |
| iOS | ${values["ios-state"]} | ${values["ios-store-version"] || "not live"} |
| Safari macOS | ${values["safari-state"]} | ${values["safari-store-version"] || "not live"} |

Last check: [GitHub Actions](${values["workflow-url"]})
${dashboardEnd}`;
  const current = String(body || "").match(
    /<!-- apple-release-state:([^>]+) -->/
  )?.[1];
  const expression = new RegExp(
    `${dashboardStart.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*?${dashboardEnd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`
  );
  const nextBody = expression.test(String(body || ""))
    ? String(body).replace(expression, block)
    : `${String(body || "").trim()}${body ? "\n\n" : ""}${block}`;
  return { body: nextBody, changed: current !== stateKey, stateKey };
}

export function sanitizeAscOutput(value: unknown) {
  return String(value || "Unavailable.")
    .replace(
      /-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/gi,
      "[redacted private key]"
    )
    .replace(
      /(^|\n)([^\n]*(?:authorization|password|private[_ -]?key|secret|token)[^:\n=]*[:=])[^\n]*/gi,
      "$1$2 [redacted]"
    )
    .slice(0, 6000)
    .trim();
}

export const listIssues = (version: string) =>
  ghJson(
    [
      "issue",
      "list",
      "--state",
      "all",
      "--search",
      `${issueTitle(version)} in:title`,
      "--limit",
      "100",
      "--json",
      "number,title,state,url,body",
    ],
    ReleaseIssues,
    "[]"
  );

const readOptional = Effect.fnUntraced(function* (
  filePath: string | undefined
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(filePath && (yield* fs.exists(filePath)))) {
    return "Unavailable.";
  }
  return sanitizeAscOutput(yield* fs.readFileString(filePath));
});

const releaseWorkflows = new Set(["apple-release.yml"]);
const applePlatforms = new Set(["ios", "macos", "both"]);

/** The issue text for a failed run; `status` and `doctor` are the redacted asc output. */
export function failureBody(
  values: Flags,
  {
    status = "Unavailable.",
    doctor = "Unavailable.",
  }: { doctor?: string; status?: string } = {}
) {
  const platform = values.platform ?? "";
  if (!new Set(["IOS", "MAC_OS"]).has(platform)) {
    throw new Error(`Unsupported platform: ${platform}`);
  }
  const workflowUrl = githubWorkflowUrl(values["workflow-url"]);
  const workflowFile = values["workflow-file"] ?? "apple-release.yml";
  if (!releaseWorkflows.has(workflowFile)) {
    throw new Error(`Unsupported release workflow: ${workflowFile}`);
  }
  const platforms = values.platforms;
  if (platforms !== undefined && !applePlatforms.has(platforms)) {
    throw new Error(`Unsupported platforms input: ${platforms}`);
  }
  const platformsInput = platforms ? ` -f platforms=${platforms}` : "";
  return `<!-- apple-release:v${values.version} -->
The ${platform} App Store release for v${values.version} reached a terminal workflow failure.

- App Store Connect app: ${values["app-id"]}
- Platform: ${platform}
- Workflow: ${workflowUrl}

Redacted asc status:

\`\`\`text
${status}
\`\`\`

asc review doctor remediation:

\`\`\`text
${doctor}
\`\`\`

Rerun after remediation:

\`\`\`bash
gh workflow run ${workflowFile} --ref main -f version=${values.version}${platformsInput} -f dry_run=false
\`\`\``;
}

const reportFailure = Effect.fnUntraced(function* (values: Flags) {
  const version = yield* attempt(() => required(values.version, "version"));
  yield* attempt(() => parseVersion(version));
  const outputs = yield* Effect.all({
    status: readOptional(values["status-file"]),
    doctor: readOptional(values["doctor-file"]),
  });
  const body = yield* attempt(() => failureBody(values, outputs));
  const issue = exactIssue(yield* listIssues(version), version);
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
});

export const reportStatus = Effect.fnUntraced(function* (values: Flags) {
  const version = yield* attempt(() => required(values.version, "version"));
  yield* attempt(() => parseVersion(version));
  const workflowUrl = yield* attempt(() =>
    githubWorkflowUrl(values["workflow-url"])
  );
  const issue = exactIssue(yield* listIssues(version), version);
  if (!issue) {
    yield* Console.log(`No Apple release issue exists for v${version}.`);
    return;
  }

  const iosState = (values["ios-state"] ?? "").trim().toUpperCase();
  const safariState = (values["safari-state"] ?? "").trim().toUpperCase();
  const iosStoreVersion = values["ios-store-version"]?.trim() || "NOT_LIVE";
  const safariStoreVersion =
    values["safari-store-version"]?.trim() || "NOT_LIVE";
  const bothLive =
    isStorefrontLive(iosState, iosStoreVersion, version) &&
    isStorefrontLive(safariState, safariStoreVersion, version);
  const dashboard = releaseDashboard(issue.body, {
    ...values,
    "ios-state": iosState,
    "safari-state": safariState,
    "ios-store-version": iosStoreVersion,
    "safari-store-version": safariStoreVersion,
    "workflow-url": workflowUrl,
  });
  const transition = `Apple release status changed: iOS ${iosState} (storefront ${iosStoreVersion}); Safari macOS ${safariState} (storefront ${safariStoreVersion}). [Workflow](${workflowUrl})`;
  if (issue.state === "OPEN") {
    yield* gh([
      "issue",
      "edit",
      String(issue.number),
      "--body",
      dashboard.body,
    ]);
    if (dashboard.changed) {
      yield* gh([
        "issue",
        "comment",
        String(issue.number),
        "--body",
        transition,
      ]);
    }
    if (bothLive) {
      yield* gh([
        "issue",
        "close",
        String(issue.number),
        "--comment",
        "Both App Store versions are live. Closing the release issue.",
      ]);
    }
  }
  yield* Console.log(issue.url);
});

const listOpenVersions = Effect.fnUntraced(function* () {
  const issues = yield* ghJson(
    [
      "issue",
      "list",
      "--state",
      "open",
      "--search",
      '"Apple release v" in:title',
      "--limit",
      "100",
      "--json",
      "title,state",
    ],
    ReleaseIssues,
    "[]"
  );
  yield* Console.log(JSON.stringify(openReleaseVersions(issues)));
});

const main = Effect.fn("appleReleaseIssue")(function* (argv: string[]) {
  const [command, ...args] = argv;
  const values = yield* attempt(() => parseArguments(args));
  const program = Effect.gen(function* () {
    if (command === "failure") {
      return yield* reportFailure(values);
    }
    if (command === "status") {
      return yield* reportStatus(values);
    }
    if (command === "versions") {
      return yield* listOpenVersions();
    }
    if (command === "mac-due") {
      return yield* Console.log(
        isMacReleaseDue(values["ios-state"], values["safari-state"])
      );
    }
    return yield* new ScriptFailure({
      message: "Expected failure, status, versions, or mac-due command.",
    });
  });
  yield* program.pipe(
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
