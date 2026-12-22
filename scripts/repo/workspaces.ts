import fs from "node:fs";
import path from "node:path";
import { Data, Result } from "effect";

class WorkspacePatternUnsupported extends Data.TaggedError(
  "WorkspacePatternUnsupported"
)<{ readonly message: string }> {}

/** The folders one `workspaces` entry names: a folder, or `<parent>/*`. */
const foldersOf = (repoRoot: string, pattern: string) => {
  if (!pattern.includes("*")) {
    return Result.succeed([pattern]);
  }
  const parent = pattern.slice(0, -2);
  if (!pattern.endsWith("/*") || parent.includes("*")) {
    return Result.fail(
      new WorkspacePatternUnsupported({
        message: `Unsupported workspace pattern: ${pattern}`,
      })
    );
  }
  return Result.succeed(
    // A workspace folder the root manifest names.
    // nosemgrep: javascript_pathtraversal_rule-non-literal-fs-filename
    fs
      .readdirSync(path.join(repoRoot, parent), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${parent}/${entry.name}`)
  );
};

export function workspaceDirectories(repoRoot: string): string[] {
  const { workspaces = [] } = JSON.parse(
    // The repository's own root manifest.
    // nosemgrep: javascript_pathtraversal_rule-non-literal-fs-filename
    fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")
  ) as { workspaces?: string[] };
  // A pattern this doesn't read is a mistake in the committed manifest.
  return workspaces
    .flatMap((pattern) => Result.getOrThrow(foldersOf(repoRoot, pattern)))
    .filter((directory) =>
      // A workspace folder the root manifest names.
      // nosemgrep: javascript_pathtraversal_rule-non-literal-fs-filename
      fs.existsSync(path.join(repoRoot, directory, "package.json"))
    )
    .sort();
}
