/**
 * The npm Release workflow's steps (.github/workflows/npm-release.yml):
 * teak-sdk and teak-cli to npm, com.teakvault/mcp to the MCP Registry.
 *
 *   version              the version to release: the tag's, or the root one
 *                        for a dry run; checks every manifest carries it
 *   npm-check <package>  whether npm already has <package>@VERSION
 *   sdk-pack             builds and packs the SDK, then tests the tarball
 *                        outside the monorepo
 *   cli-build            builds the CLI and checks it reports VERSION
 *   npm-publish <sdk|cli>
 *   mcp-check            whether the registry already has VERSION
 *   mcp-publisher        downloads mcp-publisher and verifies it with cosign
 *   mcp-publish          logs in with the DNS key and publishes
 *   mcp-confirm          waits for the registry to list VERSION
 */
import { join } from "node:path";
import { Console, Effect, FileSystem, Layer, Schedule, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { assertLockstep } from "../release/release-version.ts";
import {
  Actions,
  env,
  exec,
  optionalEnv,
  output,
  succeeds,
  summary,
} from "./actions.ts";

const ROOT = join(import.meta.dir, "../..");
export const SERVER_NAME = "com.teakvault/mcp";
/** Pinned and checked with cosign, as the registry's GitHub Actions guide asks. */
export const MCP_PUBLISHER_VERSION = "v1.8.7";
const PACKAGES = { sdk: "teak-sdk", cli: "teak-cli" } as const;

const dryRun = optionalEnv("DRY_RUN").pipe(
  Effect.map((value) => value === "true")
);

const Manifest = Schema.fromJsonString(
  Schema.Struct({ version: Schema.String })
);

/** The version a run releases: a v* tag's, or the root one for a dry run. */
export const releaseVersionOf = (
  ref: { readonly type?: string; readonly name?: string },
  dry: boolean,
  rootVersion: string
): string | undefined => {
  if (ref.type === "tag" && ref.name?.startsWith("v")) {
    return ref.name.slice(1);
  }
  return dry ? rootVersion : undefined;
};

const version = Effect.fn("npmRelease.version")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const root = yield* Schema.decodeUnknownEffect(Manifest)(
    yield* fs.readFileString(join(ROOT, "package.json"))
  ).pipe(Effect.orDie);
  const resolved = releaseVersionOf(
    {
      type: yield* optionalEnv("GITHUB_REF_TYPE"),
      name: yield* optionalEnv("GITHUB_REF_NAME"),
    },
    yield* dryRun,
    root.version
  );
  if (resolved === undefined) {
    return yield* new ScriptFailure({
      message:
        "Publishing needs a v* tag; dispatch with dry_run to test a branch.",
    });
  }
  yield* assertLockstep(ROOT, resolved).pipe(
    Effect.mapError((error) => new ScriptFailure({ message: error.message }))
  );
  yield* output({ version: resolved });
});

const npmCheck = Effect.fn("npmRelease.npmCheck")(function* (name: string) {
  const v = yield* env("VERSION");
  const published = yield* succeeds(["npm", "view", `${name}@${v}`, "version"]);
  if (published) {
    yield* Console.log(`${name}@${v} is already published.`);
  }
  yield* output({ publish: String(!published) });
});

const tarball = Effect.gen(function* () {
  return join(
    yield* env("RUNNER_TEMP"),
    `teak-sdk-${yield* env("VERSION")}.tgz`
  );
});

const sdkPack = Effect.fn("npmRelease.sdkPack")(function* () {
  yield* exec(["bun", "run", "--cwd", "packages/sdk", "build"], {
    cwd: ROOT,
    echo: true,
  });
  yield* exec(
    [
      "npm",
      "pack",
      "./packages/sdk/dist",
      "--ignore-scripts",
      "--pack-destination",
      yield* env("RUNNER_TEMP"),
    ],
    { cwd: ROOT, echo: true }
  );
  // The consumer test installs the exact tarball that is published into a
  // project outside the monorepo and type-checks and runs it there.
  yield* exec(
    ["bun", "--no-env-file", "test", "scripts/repo/sdk-package.test.ts"],
    {
      cwd: ROOT,
      echo: true,
      env: { TEAK_SDK_RELEASE_ARTIFACT: yield* tarball },
    }
  );
});

const cliBuild = Effect.fn("npmRelease.cliBuild")(function* () {
  const v = yield* env("VERSION");
  yield* exec(["bun", "run", "build:cli"], { cwd: ROOT, echo: true });
  const reported = (yield* exec(
    ["node", "apps/cli/dist/index.js", "--version"],
    {
      cwd: ROOT,
    }
  )).trim();
  if (reported !== v) {
    return yield* new ScriptFailure({
      message: `The built CLI reports ${reported}, not ${v}.`,
    });
  }
});

const npmPublish = Effect.fn("npmRelease.npmPublish")(function* (
  which: keyof typeof PACKAGES
) {
  const v = yield* env("VERSION");
  const flags = (yield* dryRun) ? ["--dry-run"] : [];
  yield* which === "sdk"
    ? exec(
        [
          "npm",
          "publish",
          yield* tarball,
          "--provenance",
          "--access",
          "public",
          ...flags,
        ],
        { cwd: ROOT, echo: true }
      )
    : exec(["npm", "publish", "--provenance", "--access", "public", ...flags], {
        cwd: join(ROOT, "apps/cli"),
        echo: true,
      });
  yield* summary(`- npm: ${PACKAGES[which]}@${v}`);
});

const registryUrl = (v: string) =>
  `https://registry.modelcontextprotocol.io/v0/servers/${encodeURIComponent(SERVER_NAME)}/versions/${v}`;

const registryStatus = (v: string) =>
  HttpClient.get(registryUrl(v)).pipe(
    Effect.map((response) => response.status),
    Effect.mapError(
      (error) =>
        new ScriptFailure({
          message: `The MCP Registry didn't answer: ${error.message}`,
        })
    )
  );

// The registry refuses a version it already has, so a rerun after a
// successful publish passes here instead of failing.
const mcpCheck = Effect.fn("npmRelease.mcpCheck")(function* () {
  const v = yield* env("VERSION");
  const status = yield* registryStatus(v);
  if (status === 200) {
    yield* Console.log(`${SERVER_NAME} ${v} is already in the registry.`);
    yield* output({ publish: "false" });
  } else if (status === 404) {
    yield* output({ publish: "true" });
  } else {
    return yield* new ScriptFailure({
      message: `The registry answered ${status} for ${SERVER_NAME} ${v}.`,
    });
  }
});

const download = Effect.fn("npmRelease.download")(function* (
  url: string,
  to: string
) {
  const fs = yield* FileSystem.FileSystem;
  const body = yield* HttpClient.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.arrayBuffer),
    Effect.mapError(
      (error) =>
        new ScriptFailure({
          message: `Couldn't download ${url}: ${error.message}`,
        })
    )
  );
  yield* fs.writeFile(to, new Uint8Array(body));
});

const mcpPublisher = Effect.fn("npmRelease.mcpPublisher")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const archive = "mcp-publisher_linux_amd64.tar.gz";
  const base = `https://github.com/modelcontextprotocol/registry/releases/download/${MCP_PUBLISHER_VERSION}`;
  yield* download(`${base}/${archive}`, join(ROOT, archive));
  yield* download(
    `${base}/${archive}.sigstore.json`,
    join(ROOT, `${archive}.sigstore.json`)
  );
  yield* exec(
    [
      "cosign",
      "verify-blob",
      "--bundle",
      `${archive}.sigstore.json`,
      "--certificate-identity",
      `https://github.com/modelcontextprotocol/registry/.github/workflows/release.yml@refs/tags/${MCP_PUBLISHER_VERSION}`,
      "--certificate-oidc-issuer",
      "https://token.actions.githubusercontent.com",
      archive,
    ],
    { cwd: ROOT }
  );
  yield* exec(["tar", "xzf", archive, "mcp-publisher"], { cwd: ROOT });
  yield* fs.remove(join(ROOT, archive));
  yield* fs.remove(join(ROOT, `${archive}.sigstore.json`));
});

/** The secret is the key's 32-byte seed as hex; stored whitespace is dropped. */
export const privateKeyOf = (secret: string) => secret.replaceAll(/\s/g, "");

const mcpPublish = Effect.fn("npmRelease.mcpPublish")(function* () {
  const secret = yield* env("MCP_PRIVATE_KEY").pipe(
    Effect.mapError(
      () =>
        new ScriptFailure({
          message:
            'Missing MCP_PRIVATE_KEY. See "MCP Registry and Claude directory" in .agents/runbooks/releases.md.',
        })
    )
  );
  yield* exec(
    [
      "./mcp-publisher",
      "login",
      "dns",
      "--domain",
      "teakvault.com",
      "--private-key",
      privateKeyOf(secret),
    ],
    { cwd: ROOT, failure: "mcp-publisher couldn't log in with the DNS key." }
  );
  yield* exec(["./mcp-publisher", "publish"], { cwd: ROOT, echo: true });
});

const mcpConfirm = Effect.fn("npmRelease.mcpConfirm")(function* () {
  const v = yield* env("VERSION");
  yield* registryStatus(v).pipe(
    Effect.filterOrFail(
      (status) => status === 200,
      () =>
        new ScriptFailure({
          message: `${SERVER_NAME} ${v} isn't listed in the registry.`,
        })
    ),
    Effect.retry({ schedule: Schedule.spaced("6 seconds"), times: 9 })
  );
  yield* summary(`- MCP Registry: ${SERVER_NAME} ${v}`);
});

const USAGE =
  "Usage: bun scripts/ci/npm-release.ts version | npm-check <package> | sdk-pack | cli-build | npm-publish <sdk|cli> | mcp-check | mcp-publisher | mcp-publish | mcp-confirm";

export const main = (args: readonly string[]) =>
  Effect.gen(function* () {
    const [command, arg] = args;
    switch (command) {
      case "version":
        return yield* version();
      case "npm-check":
        return yield* npmCheck(arg ?? "");
      case "sdk-pack":
        return yield* sdkPack();
      case "cli-build":
        return yield* cliBuild();
      case "npm-publish":
        if (arg === "sdk" || arg === "cli") {
          return yield* npmPublish(arg);
        }
        break;
      case "mcp-check":
        return yield* mcpCheck();
      case "mcp-publisher":
        return yield* mcpPublisher();
      case "mcp-publish":
        return yield* mcpPublish();
      case "mcp-confirm":
        return yield* mcpConfirm();
      default:
        break;
    }
    return yield* new ScriptFailure({ message: USAGE });
  }).pipe(Effect.provide(Layer.mergeAll(Actions.layer)));

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
