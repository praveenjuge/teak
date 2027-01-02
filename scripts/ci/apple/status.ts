/**
 * The Apple Release Status workflow's check: each pending release's App
 * Store state and storefront version, its release issue brought up to date,
 * and the Mac release started once iOS is live.
 */
import { Console, Effect, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { ScriptFailure } from "../../lib/runtime.ts";
import {
  isMacReleaseDue,
  openReleaseVersions,
  reportStatus,
} from "../../release/apple-release-issue.ts";
import { gh, ghJson, ReleaseIssues } from "../../release/gh.ts";
import { releaseVersion } from "../../release/release-version.ts";
import { env, optionalEnv, summary } from "../actions.ts";
import {
  asc,
  pick,
  ROOT,
  readJsonFile,
  rowsOf,
  validateAsc,
  versionState,
} from "./shared.ts";

export const versionsToCheck = (
  requested: string | undefined,
  automatic: boolean,
  rootVersion: string,
  openVersions: readonly string[]
) => {
  if (requested) {
    return [requested];
  }
  return automatic
    ? [...new Set([...openVersions, rootVersion])].sort()
    : [rootVersion];
};

export const macReleaseRan = (titles: readonly string[], version: string) =>
  titles.some(
    (title) =>
      title === `Apple Mac ${version} (release)` ||
      title === `Apple iOS + Mac ${version} (release)`
  );

const Lookup = Schema.Struct({
  results: Schema.Array(
    Schema.Struct({ version: Schema.optional(Schema.String) })
  ),
});

export const storefrontVersion = Effect.fn("apple.storefrontVersion")(
  function* (appId: string) {
    const client = (yield* HttpClient.HttpClient).pipe(
      HttpClient.filterStatusOk,
      HttpClient.retryTransient({
        schedule: Schedule.spaced("2 seconds"),
        times: 3,
      })
    );
    const lookup = yield* client
      .execute(
        HttpClientRequest.get("https://itunes.apple.com/lookup").pipe(
          HttpClientRequest.setUrlParams({ id: appId, country: "us" })
        )
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Lookup)),
        Effect.timeout("30 seconds"),
        Effect.mapError(
          (error) =>
            new ScriptFailure({
              message: `Apple's lookup for ${appId} failed: ${error.message}`,
            })
        )
      );
    return lookup.results[0]?.version ?? "NOT_LIVE";
  }
);

const validVersion = (version: string) =>
  Effect.fromResult(releaseVersion(version)).pipe(
    Effect.mapError(
      () =>
        new ScriptFailure({
          message: `Expected a version like 1.0.93, not ${version}.`,
        })
    )
  );

export const status = Effect.fn("apple.status")(function* () {
  const iosAppId = yield* env("IOS_APP_ID");
  const macAppId = yield* env("SAFARI_APP_ID");
  const requested = yield* optionalEnv("REQUESTED_VERSION");
  const automatic = (yield* optionalEnv("AUTOMATIC")) === "true";
  const updateIssues = (yield* optionalEnv("UPDATE_ISSUES")) === "true";
  const rootVersion =
    pick(yield* readJsonFile(`${ROOT}/package.json`), ["version"]) ?? "";
  const failed = (error: { readonly message: string }) =>
    new ScriptFailure({ message: error.message });
  const openVersions =
    !requested && automatic
      ? openReleaseVersions(
          yield* ghJson(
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
          ).pipe(Effect.mapError(failed))
        )
      : [];
  const versions = versionsToCheck(
    requested,
    automatic,
    rootVersion,
    openVersions
  );
  yield* validateAsc();
  const workflowUrl = `${yield* env("GITHUB_SERVER_URL")}/${yield* env("GITHUB_REPOSITORY")}/actions/runs/${yield* env("GITHUB_RUN_ID")}`;

  for (const version of versions) {
    yield* validVersion(version);
    const latest = (appId: string, platform: string) =>
      asc([
        "versions",
        "list",
        "--app",
        appId,
        "--platform",
        platform,
        "--version",
        version,
        "--limit",
        "1",
      ]).pipe(Effect.map((reply) => rowsOf(reply)[0]));
    const [ios, mac] = yield* Effect.all([
      latest(iosAppId, "IOS"),
      latest(macAppId, "MAC_OS"),
    ]).pipe(
      Effect.retry({ schedule: Schedule.exponential("10 seconds"), times: 2 })
    );
    const iosState = versionState(ios) ?? "NOT_CREATED";
    const macState = versionState(mac) ?? "NOT_CREATED";
    const iosStore = yield* storefrontVersion(iosAppId);
    const macStore = yield* storefrontVersion(macAppId);
    yield* summary(
      [
        `### Apple release v${version}`,
        `- iOS: ${iosState} (${pick(ios, ["id"]) ?? "n/a"}); storefront ${iosStore}`,
        `- Safari macOS: ${macState} (${pick(mac, ["id"]) ?? "n/a"}); storefront ${macStore}`,
      ].join("\n")
    );
    if (updateIssues) {
      yield* reportStatus({
        version,
        "ios-state": iosState,
        "ios-store-version": iosStore,
        "safari-state": macState,
        "safari-store-version": macStore,
        "workflow-url": workflowUrl,
      }).pipe(
        Effect.mapError((error) =>
          error instanceof ScriptFailure ? error : failed(error)
        )
      );
    }

    // The schedule and the webhook ship the Mac once iOS is live: only for
    // the version on main (the next release replaces an older one), from its
    // tag, so a push to main while it waits for a Mac can't stop it, and
    // once per version (a run that fails reports to the release issue; one
    // that found no Mac starts itself again).
    if (
      automatic &&
      version === rootVersion &&
      isMacReleaseDue(iosState, macState)
    ) {
      const titles = yield* ghJson(
        [
          "run",
          "list",
          "--workflow",
          "apple-release.yml",
          "--limit",
          "1000",
          "--json",
          "displayTitle",
          "--jq",
          "[.[].displayTitle]",
        ],
        Schema.Array(Schema.String),
        "[]"
      ).pipe(Effect.mapError(failed));
      if (!macReleaseRan(titles, version)) {
        yield* gh([
          "workflow",
          "run",
          "apple-release.yml",
          "--ref",
          `v${version}`,
          "-f",
          `version=${version}`,
          "-f",
          "platforms=macos",
          "-f",
          "dry_run=false",
        ]).pipe(Effect.mapError(failed));
        yield* Console.log(`Started the Mac release for ${version}.`);
        yield* summary("- Started the Mac release: iOS is live.");
      }
    }
  }
});
