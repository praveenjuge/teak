import { Console, Effect, Result } from "effect";
import { runScript, ScriptFailure } from "../lib/runtime.ts";
import { type Checked, checked, invalid, readJson } from "./release-cli.ts";

const positiveIntegerPattern = /^[1-9]\d*$/;

interface AppleBuildsResponse {
  data?: { attributes?: { version?: unknown } }[];
}

export function nextAppleBuildNumber(
  ...buildsPerPlatform: AppleBuildsResponse[]
): Checked<string> {
  if (
    buildsPerPlatform.length === 0 ||
    !buildsPerPlatform.every(
      (response) => response && Array.isArray(response.data)
    )
  ) {
    return invalid("Expected an App Store Connect builds response.");
  }

  let maximum = 0n;
  for (const build of buildsPerPlatform.flatMap(
    (response) => response.data ?? []
  )) {
    const value = String(build?.attributes?.version ?? "");
    if (!positiveIntegerPattern.test(value)) {
      return invalid(`Unsafe App Store build number: ${value || "missing"}.`);
    }
    const current = BigInt(value);
    if (current > maximum) {
      maximum = current;
    }
  }
  return Result.succeed(String(maximum + 1n));
}

const main = Effect.fn("appleBuildNumber")(function* (filePaths: string[]) {
  if (filePaths.length === 0) {
    return yield* new ScriptFailure({
      message:
        "Usage: bun scripts/release/apple-build-number.ts <builds.json> [more-builds.json...]",
    });
  }
  const responses = yield* Effect.forEach(filePaths, (filePath) =>
    readJson<AppleBuildsResponse>(filePath, filePath)
  );
  yield* Console.log(yield* checked(nextAppleBuildNumber(...responses)));
});

if (import.meta.main) {
  runScript(main(process.argv.slice(2)));
}
