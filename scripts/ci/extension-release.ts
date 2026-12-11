/**
 * The Extension Release workflow's steps (.github/workflows/extension-release.yml),
 * for `chrome` and `firefox`:
 *
 *   check <browser>    whether the tag's release already has this browser's zip
 *   verify-version     apps/extension/package.json carries the tag's version
 *   locate <browser>   copies the built zip (and Firefox's sources zip) to its
 *                      release name
 *   secrets <browser>  the store credentials are set
 *   chrome-cancel      cancels a pending Chrome Web Store submission, if any
 *   chrome-publish     uploads and publishes to the Chrome Web Store
 *   amo-submit         submits the listed Firefox version to AMO
 *   upload <files...>  uploads to the tag's GitHub Release
 */
import { join } from "node:path";
import { Console, Effect, FileSystem, Layer, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { runCommand } from "../dev/proc.ts";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { Gh } from "../release/gh.ts";
import { Actions, env, exec, output } from "./actions.ts";
import {
  releaseAssets,
  requireSecrets,
  tagVersion,
  uploadAssets,
} from "./release-assets.ts";

const ROOT = join(import.meta.dir, "../..");
const EXTENSION = join(ROOT, "apps/extension");
const OUTPUT = join(EXTENSION, ".output");

type Browser = "chrome" | "firefox";

export const releaseZipName = (version: string, kind: Browser | "sources") =>
  `teak-extension-${version}-${kind}.zip`;

const check = Effect.fn("extensionRelease.check")(function* (browser: Browser) {
  const tag = yield* env("TAG_NAME");
  const expected = releaseZipName(yield* tagVersion, browser);
  const assets = yield* releaseAssets(yield* env("GITHUB_REPOSITORY"), tag);
  const done = assets.includes(expected);
  if (done) {
    yield* Console.log(
      `Release ${tag} already contains ${expected}; skipping the ${browser} release.`
    );
  }
  yield* output({ should_run: String(!done) });
});

const Manifest = Schema.fromJsonString(
  Schema.Struct({ version: Schema.String })
);

const verifyVersion = Effect.fn("extensionRelease.verifyVersion")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const version = yield* tagVersion;
  const { version: pkg } = yield* Schema.decodeUnknownEffect(Manifest)(
    yield* fs.readFileString(join(EXTENSION, "package.json"))
  ).pipe(Effect.orDie);
  if (pkg !== version) {
    return yield* new ScriptFailure({
      message: `Tag version (${version}) does not match apps/extension/package.json version (${pkg}).\nRun bun run release:prepare ${version} before tagging.`,
    });
  }
});

const locate = Effect.fn("extensionRelease.locate")(function* (
  browser: Browser
) {
  const fs = yield* FileSystem.FileSystem;
  const version = yield* tagVersion;
  const built = yield* fs
    .readDirectory(OUTPUT)
    .pipe(Effect.orElseSucceed(() => []));
  const find = (suffix: string) => built.find((name) => name.endsWith(suffix));
  const kinds: (Browser | "sources")[] =
    browser === "chrome" ? ["chrome"] : ["firefox", "sources"];
  const outputs: Record<string, string> = {};
  for (const kind of kinds) {
    const zip = find(`-${kind}.zip`);
    if (!zip) {
      return yield* new ScriptFailure({
        message: `Could not find the built ${kind} zip under apps/extension/.output (it holds: ${built.join(", ") || "nothing"}).`,
      });
    }
    const name = releaseZipName(version, kind);
    yield* fs.copyFile(join(OUTPUT, zip), join(OUTPUT, name));
    outputs[kind === "sources" ? "sources_zip_path" : "release_zip_path"] =
      `apps/extension/.output/${name}`;
  }
  yield* output(outputs);
});

const SECRETS = {
  chrome: [
    "CHROME_EXTENSION_ID",
    "CHROME_PUBLISHER_ID",
    "CHROME_CLIENT_ID",
    "CHROME_CLIENT_SECRET",
    "CHROME_REFRESH_TOKEN",
  ],
  firefox: ["AMO_JWT_ISSUER", "AMO_JWT_SECRET"],
} as const;

const Token = Schema.Struct({ access_token: Schema.String });

/**
 * Cancels an in-review Chrome Web Store submission, for a clean slate
 * before the upload. The v2 API answers 200 when it cancelled one, and an
 * error status otherwise (usually: nothing to cancel); both are fine.
 */
const chromeCancel = Effect.fn("extensionRelease.chromeCancel")(
  function* () {
    const client = yield* HttpClient.HttpClient;
    const token = yield* client
      .execute(
        HttpClientRequest.post("https://oauth2.googleapis.com/token").pipe(
          HttpClientRequest.bodyUrlParams({
            client_id: yield* env("CLIENT_ID"),
            client_secret: yield* env("CLIENT_SECRET"),
            refresh_token: yield* env("REFRESH_TOKEN"),
            grant_type: "refresh_token",
          })
        )
      )
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(Token)),
        Effect.mapError(
          () =>
            new ScriptFailure({
              message: "Failed to obtain Chrome Web Store access token.",
            })
        )
      );
    const url = `https://chromewebstore.googleapis.com/v2/publishers/${yield* env("PUBLISHER_ID")}/items/${yield* env("EXTENSION_ID")}:cancelSubmission`;
    const response = yield* client.execute(
      HttpClientRequest.post(url).pipe(
        HttpClientRequest.bearerToken(token.access_token),
        HttpClientRequest.setHeader("Content-Length", "0")
      )
    );
    if (response.status === 200) {
      yield* Console.log(
        "Cancelled an existing pending Chrome Web Store submission."
      );
      return;
    }
    const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
    yield* Console.log(
      `No pending submission to cancel (HTTP ${response.status}). Continuing.\n${text.slice(0, 1000)}`
    );
  },
  Effect.catchTag("HttpClientError", (error) =>
    Console.log(
      `No pending submission to cancel (${error.message}). Continuing.`
    )
  )
);

const chromePublish = Effect.fn("extensionRelease.chromePublish")(function* (
  zip: string
) {
  const id = yield* env("EXTENSION_ID");
  const cli = ["npx", "-y", "chrome-webstore-upload-cli@3"];
  yield* exec([...cli, "upload", "--source", zip, "--extension-id", id], {
    cwd: ROOT,
    echo: true,
  });
  yield* exec([...cli, "publish", "--extension-id", id], {
    cwd: ROOT,
    echo: true,
  });
});

/** Whether a failed web-ext sign only says AMO already has this version. */
export const amoAlreadyHas = (log: string) =>
  /version .* already exists/i.test(log);

// Every listed version ships its sources for AMO's review. web-ext returns
// once AMO accepts the upload; review continues on AMO.
const amoSubmit = Effect.fn("extensionRelease.amoSubmit")(function* (
  sources: string
) {
  const result = yield* runCommand(
    [
      "npx",
      "-y",
      "web-ext@8",
      "sign",
      "--channel=listed",
      "--source-dir",
      "apps/extension/.output/firefox-mv3",
      "--artifacts-dir",
      join(yield* env("RUNNER_TEMP"), "amo"),
      "--upload-source-code",
      sources,
      "--approval-timeout",
      "0",
    ],
    { cwd: ROOT, timeoutMs: 900_000 }
  ).pipe(
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
  const log = `${result.stdout}${result.stderr}`;
  yield* Console.log(log.trimEnd());
  if (result.exitCode === 0) {
    return;
  }
  if (amoAlreadyHas(log)) {
    yield* Console.log("AMO already has this version; nothing to submit.");
    return;
  }
  return yield* new ScriptFailure({ message: "web-ext sign failed." });
});

const USAGE =
  "Usage: bun scripts/ci/extension-release.ts check|locate|secrets <chrome|firefox> | verify-version | chrome-cancel | chrome-publish <zip> | amo-submit <sources-zip> | upload <files...>";

const browserOf = (
  value: string | undefined
): Effect.Effect<Browser, ScriptFailure> =>
  value === "chrome" || value === "firefox"
    ? Effect.succeed(value)
    : Effect.fail(new ScriptFailure({ message: USAGE }));

export const main = (args: readonly string[]) =>
  Effect.gen(function* () {
    const [command, arg, ...rest] = args;
    switch (command) {
      case "check":
        return yield* check(yield* browserOf(arg));
      case "verify-version":
        return yield* verifyVersion();
      case "locate":
        return yield* locate(yield* browserOf(arg));
      case "secrets": {
        const browser = yield* browserOf(arg);
        return yield* requireSecrets(
          browser === "chrome" ? "Chrome Web Store" : "AMO",
          SECRETS[browser]
        );
      }
      case "chrome-cancel":
        return yield* chromeCancel();
      case "chrome-publish":
        if (arg) {
          return yield* chromePublish(arg);
        }
        break;
      case "amo-submit":
        if (arg) {
          return yield* amoSubmit(arg);
        }
        break;
      case "upload":
        if (arg) {
          return yield* uploadAssets([arg, ...rest]);
        }
        break;
      default:
        break;
    }
    return yield* new ScriptFailure({ message: USAGE });
  }).pipe(Effect.provide(Layer.mergeAll(Actions.layer, Gh.layer)));

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
