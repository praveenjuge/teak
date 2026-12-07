import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const script = path.resolve(import.meta.dir, "./publish-apple.sh");

const platforms = {
  "apple-mac": {
    directory: "apps/apple/store/screenshots/mac/en-US",
    displayType: "APP_DESKTOP",
  },
  "apple-iphone": {
    directory: "apps/apple/store/screenshots/iphone/en-US",
    displayType: "APP_IPHONE_67",
  },
  "apple-ipad": {
    directory: "apps/apple/store/screenshots/ipad/en-US",
    displayType: "APP_IPAD_PRO_3GEN_129",
  },
};

function run(
  existingMatches: boolean,
  invalidLocal = false,
  uploadFails = false,
  assetFails = false,
  platform: keyof typeof platforms = "apple-mac",
  configured = ["01-library.png"]
) {
  const root = mkdtempSync(path.join(tmpdir(), "teak-store-screenshots-"));
  const assets = path.join(root, platforms[platform].directory);
  mkdirSync(assets, { recursive: true });
  mkdirSync(path.join(root, "apps/apple/store"), { recursive: true });
  mkdirSync(path.join(root, "bin"));
  writeFileSync(
    path.join(root, "apps/apple/store/store.config.json"),
    JSON.stringify({
      locale: "en-US",
      screenshots: {
        iphone: [],
        ipad: [],
        mac: [],
        [platform.replace("apple-", "")]: configured,
      },
    })
  );
  const bytes = Buffer.from("screenshot fixture");
  writeFileSync(path.join(assets, "01-library.png"), bytes);
  const attributes = {
    fileName: "01-library.png",
    sourceFileChecksum: createHash("md5").update(bytes).digest("hex"),
    assetDeliveryState: { state: assetFails ? "FAILED" : "COMPLETE" },
  };
  const remote = {
    sets: [
      {
        set: {
          attributes: {
            screenshotDisplayType: platforms[platform].displayType,
          },
        },
        screenshots: [{ attributes }],
      },
    ],
  };
  writeFileSync(path.join(root, "remote.json"), JSON.stringify(remote));
  remote.sets[0].screenshots[0].attributes = {
    ...attributes,
    sourceFileChecksum: "stale-checksum",
  };
  writeFileSync(path.join(root, "remote-stale.json"), JSON.stringify(remote));
  writeFileSync(
    path.join(root, "localizations.json"),
    JSON.stringify({
      data: [{ id: "locale-id", attributes: { locale: "en-US" } }],
    })
  );
  // A plain sh fake: one starting under a second each, where a bun one cost
  // the whole file seconds. Each call's arguments go on one line, separated
  // by the unit separator.
  const asc = path.join(root, "bin/asc");
  writeFileSync(
    asc,
    `#!/bin/sh
{ printf '%s\\037' "$@"; printf '\\n'; } >> calls.log
if [ "$1" = localizations ]; then cat localizations.json; exit 0; fi
case "$2" in
  validate) ${invalidLocal} && exit 1; echo '{}' ;;
  upload) ${uploadFails} && exit 1; : > uploaded; echo '{}' ;;
  list)
    if ${existingMatches} || [ -e uploaded ]; then cat remote.json; else cat remote-stale.json; fi ;;
  *) exit 2 ;;
esac
`
  );
  chmodSync(asc, 0o755);
  const result = Bun.spawnSync(["bash", script, platform, "version-id"], {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${path.join(root, "bin")}:${process.env.PATH}`,
      RUNNER_TEMP: root,
      GITHUB_STEP_SUMMARY: path.join(root, "summary"),
    },
  });
  const calls = readFileSync(path.join(root, "calls.log"), "utf8")
    .trim()
    .split("\n")
    .map((line) => line.split("\u001f").slice(0, -1));
  return { result, calls, root };
}

test("preserves an identical completed screenshot set on rerun", () => {
  const { result, calls, root } = run(true);
  expect(result.exitCode).toBe(0);
  expect(calls.some((args) => args[1] === "upload")).toBe(false);
  expect(readFileSync(path.join(root, "summary"), "utf8")).toContain(
    "checksum matched"
  );
});

test("replaces stale screenshots and verifies the uploaded bytes before completing", () => {
  const { result, calls } = run(false);
  expect(result.exitCode).toBe(0);
  expect(calls.find((args) => args[1] === "upload")).toEqual([
    "screenshots",
    "upload",
    "--version-localization",
    "locale-id",
    "--path",
    "apps/apple/store/screenshots/mac/en-US",
    "--device-type",
    "APP_DESKTOP",
    "--replace",
    "--confirm",
    "--output",
    "json",
  ]);
  expect(
    calls.filter((args) => args[0] === "screenshots" && args[1] === "list")
  ).toHaveLength(2);
});

test("a screenshot missing from the configured set never replaces the existing set", () => {
  const { result, calls } = run(false, false, false, false, "apple-iphone", [
    "01-library.png",
    "02-detail.png",
  ]);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr.toString()).toContain("don't match the store config");
  expect(calls.some((args) => args[1] === "upload")).toBe(false);
});

test("invalid local screenshots never replace the existing set", () => {
  const { result, calls } = run(false, true);
  expect(result.exitCode).not.toBe(0);
  expect(calls).toHaveLength(1);
  expect(calls[0]?.[1]).toBe("validate");
});

test("upload failure blocks release readiness", () => {
  const { result, calls } = run(false, false, true);
  expect(result.exitCode).not.toBe(0);
  expect(
    calls.filter((args) => args[0] === "screenshots" && args[1] === "list")
  ).toHaveLength(1);
});

test("Apple asset failure blocks readiness even when checksums match", () => {
  const { result, calls } = run(true, false, false, true);
  expect(result.exitCode).not.toBe(0);
  expect(calls.some((args) => args[1] === "upload")).toBe(true);
  expect(result.stderr.toString()).toContain(
    "Apple rejected a Mac screenshot asset"
  );
});
